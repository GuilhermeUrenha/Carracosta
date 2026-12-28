const { Readable } = require('node:stream');

// Reads audio straight from its address, in blocks, continuing from the same point if the connection drops.
module.exports = class DirectSource {
  static block_size = 10 * 1024 * 1024;
  static max_retries = 3;

  constructor({ url, headers }) {
    this.url = url;
    this.headers = headers;
    this.position = 0;
  }

  static from_info(info) {
    const is_direct = info.url && ['http', 'https'].includes(info.protocol);
    if (!is_direct || info.is_live) return null;

    return { url: info.url, headers: info.http_headers ?? {} };
  }

  async request() {
    const range_end = this.position + DirectSource.block_size - 1;
    const response = await fetch(this.url, {
      headers: { ...this.headers, Range: `bytes=${this.position}-${range_end}` }
    });

    const is_valid = response.status === 206 || (response.status === 200 && this.position === 0);
    if (!is_valid) {
      await response.body?.cancel();
      throw new Error(`Direct audio: HTTP ${response.status}`);
    }

    return response;
  }

  async open() {
    const first_response = await this.request();
    return Readable.from(this.read(first_response));
  }

  async *read(response) {
    let retries = 0;

    while (true) {
      try {
        response ??= await this.request();
        const has_blocks = response.status === 206;
        const total_size = Number(response.headers.get('content-range')?.split('/')[1]);

        for await (const chunk of response.body) {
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
