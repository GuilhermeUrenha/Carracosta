const fs = require('node:fs');

const Components = require('./Components.class.js');

module.exports = class TrackFetcher {
  static request_token() {
    const { client_id, client_secret, refresh_token } = Components.spotify_data;
    const body = new URLSearchParams(refresh_token
      ? { grant_type: 'refresh_token', refresh_token }
      : { grant_type: 'client_credentials' });

    return fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      body: body.toString(),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${Buffer.from(`${client_id}:${client_secret}`).toString('base64')}`,
      },
    });
  }

  static async refresh_access_token() {
    if (!Components.spotify_data) throw new Error('Missing .data/spotify.data');
    if (Components.spotify_data.access_token && Date.now() < Components.spotify_data.expiry) return;

    let response = await TrackFetcher.request_token();

    if (!response.ok && Components.spotify_data.refresh_token) {
      const { error } = await response.json();
      if (error !== 'invalid_grant') throw new Error(`Spotify login: ${error}`);

      console.log('[Spotify user login expired. Using the app login.]');
      delete Components.spotify_data.refresh_token;
      response = await TrackFetcher.request_token();
    }

    if (!response.ok) {
      const { error } = await response.json();
      throw new Error(`Spotify login: ${error}. Check client_id and client_secret.`);
    }

    const data = await response.json();

    Components.spotify_data.access_token = data.access_token;
    Components.spotify_data.expires_in = data.expires_in;
    if (data.refresh_token) Components.spotify_data.refresh_token = data.refresh_token;

    const expiry = Date.now() + data.expires_in * 1000;
    Components.spotify_data.expiry = expiry;

    const spotify_data = JSON.stringify(Components.spotify_data, null, 2); // `null, 2` formats the JSON with indentation
    fs.writeFile(Components.spotify_path, spotify_data, (err) => {
      if (err) return console.error('Error writing to file:', err);
    });
  }

  static async spotify_get(endpoint) {
    await TrackFetcher.refresh_access_token();

    const response = await fetch(`https://api.spotify.com/v1${endpoint}`, {
      headers: { 'Authorization': `Bearer ${Components.spotify_data.access_token}` },
    });

    if (!response.ok) throw new Error(`Spotify: ${response.status} on ${endpoint}`);
    return response.json();
  }
}
