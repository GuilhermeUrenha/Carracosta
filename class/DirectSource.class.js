const http = require('node:http');
const https = require('node:https');
const { Readable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');

// Reads audio straight from its address, in blocks, continuing from the same point if the connection drops.
module.exports = class DirectSource {
  static block_size = 10 * 1024 * 1024;
  static max_retries = 3;
  static retry_delay = 1000;

  static max_redirects = 5;
  static idle_timeout = 15 * 1000;

  constructor({ url, headers, available_at }) {
    this.url = url;
    this.headers = headers;
    this.available_at = available_at;
    this.position = 0;

    // YouTube ties each address to the IP that asked for it, so the same IP version has to be used.
    const ip = new URL(url).searchParams.get('ip');
    if (ip) this.family = ip.includes(':') ? 6 : 4;
  }

  static from_info(info) {
    const is_direct = info.url && ['http', 'https'].includes(info.protocol);
    if (!is_direct || info.is_live) return null;

    return {
      url: info.url,
      headers: info.http_headers ?? {},
      available_at: (info.available_at ?? 0) * 1000
    };
  }

  get(url, headers, redirects = 0) {
    const client = url.startsWith('https:') ? https : http;

    return new Promise((resolve, reject) => {
      const request = client.get(url, { headers, family: this.family, timeout: DirectSource.idle_timeout }, response => {
        const { statusCode, headers: { location } } = response;
        if (statusCode < 300 || statusCode >= 400 || !location) return resolve(response);

        response.destroy();
        if (redirects >= DirectSource.max_redirects) return reject(new Error('Direct audio: too many redirects'));
        this.get(new URL(location, url).href, headers, redirects + 1).then(resolve, reject);
      });

      request.once('timeout', () => request.destroy(new Error('Direct audio: connection timed out')));
      request.on('error', reject);
    });
  }

  async request() {
    const range_end = this.position + DirectSource.block_size - 1;
    const response = await this.get(this.url, {
      ...this.headers,
      'Accept-Encoding': 'identity',
      Range: `bytes=${this.position}-${range_end}`
    });

    const { statusCode } = response;
    const is_valid = statusCode === 206 || (statusCode === 200 && this.position === 0);
    if (!is_valid) {
      response.destroy();
      throw new Error(`Direct audio: HTTP ${statusCode}`);
    }

    return response;
  }

  // YouTube only releases the audio a few seconds after the lookup.
  async open() {
    const wait_time = this.available_at - Date.now();
    if (wait_time > 0) {
      console.log(`[YouTube wait: ${(wait_time / 1000).toFixed(1)}s]`);
      await sleep(wait_time);
    }

    const first_response = await this.request().catch(async () => {
      await sleep(DirectSource.retry_delay);
      return this.request();
    });

    return Readable.from(this.read(first_response));
  }

  async *read(response) {
    let retries = 0;

    while (true) {
      try {
        response ??= await this.request();
        const has_blocks = response.statusCode === 206;
        const total_size = Number(response.headers['content-range']?.split('/')[1]);

        for await (const chunk of response) {
          this.position += chunk.length;
          retries = 0;
          yield chunk;
        }

        if (!has_blocks || !total_size || this.position >= total_size) return;
      } catch (error) {
        if (++retries > DirectSource.max_retries) throw error;
      }

      response = null;
    }
  }
}
