# Carracosta
Music / Radio player Discord bot.

## Setup

Requires Node.js 22.12+.

1. `npm install`
2. Create `.env`:
   ```
   token=
   clientId=
   ownerId=
   musicMaxGb=2
   ```
3. Add `json/radio.json` and `json/emotes.json`.
4. Optional, for Spotify links: `.data/spotify.data` with `client_id` and `client_secret`. A `refresh_token` is optional and expires after 6 months.
5. `npm run slash` to register the commands, then `npm start`.

### Running in the background

Install pm2 once with `npm install -g pm2`, then:

* `npm run bg`: start or restart in the background
* `npm run bg:stop`: stop
* `npm run bg:logs`: show the logs

Don't use it together with `npm start`, or two copies of the bot will answer.

### Music folder

Songs not played for 3 days are deleted. If the folder goes over `musicMaxGb` (2 GB by default), the songs that haven't been played for the longest go first. Queued songs are never deleted.

### Saved queues

Each server's queue is saved to `json/queues.json`. After a restart or crash, the bot rejoins and plays the current song from the start, if someone is still in the voice channel. Stopping the queue or leaving the channel clears it.

### YouTube cookies

Songs are downloaded with `yt-dlp` and start playing while they download. The finished file stays in the `music` folder.
If YouTube asks to sign in, export the cookies in Netscape format to `.data/cookies.txt`. The bot picks the file up without a restart.
The old `.data/youtube.data` is no longer used.

If downloads stop working, update yt-dlp first: `npm update youtube-dl-exec && npm rebuild youtube-dl-exec`.

## Roadmap

* [x] Fully fix radio handler and message class
  * [x] Dettach radio selector / Simplify radio logic
* [x] Fix VoiceState / VoiceChannel change handler
* [x] Fully transition to class functions
* [x] Video chapter descriptions
  * [x] Embed descriptions -> songInfo.chapters (Current becomes bold?)
* [x] prepareSong -> next music on the queue
  * [x] prepareSong list -> in case skip while preparing
* [x] Class file separation
* [x] music file lifetime handler
* [x] Change queue_update to use interaction if possible
* [x] Music recommendations
  * [ ] Automatic recommendation queue fill system
  * [GET /recommendations](https://developer.spotify.com/documentation/web-api/reference/get-recommendations)
  * [GET /recommendations/available-genre-seeds](https://developer.spotify.com/documentation/web-api/reference/get-recommendation-genres)
* [x] New icons
  * [Solar Outline](https://www.svgrepo.com/collection/solar-outline-icons/)
* [x] Request bot to send music file attachment
* [x] Maybe progress bar? .setDescription
* [ ] Add more logging (cleared messages, re-check guilds refresh, check cleared music files, idk)
  * [ ] logger function ffs
* [x] Components class
* [ ] Button ask for ephemeral select to choose song from playlist to send to first and play immediately
* [x] save queue to file
* [ ] maybe lite-esque db infra.? (guilds, queue)
  * [ ] fn to serialize db data into json map and all
* [ ] re-attempt connection on disc. -> sep. function
* [ ] ACRCloud music recognition (Slash Command)
* [ ] Playlists
  * [ ] Playlist button -> menu similar to radio -> select_menu, save, load, delete
  * [ ] Save playlists -> modal? -> ask for name/desc. -> confirm (filter out radio/files just in case)
  * saved per guild
* [ ] Play files
* [x] Soundcloud
* [x] Deezer
* [ ] Web Dashboard
* [ ] Package bot project into .exe
  * [ ] package into background service
* [ ] Migrate from JavaScript to TypeScript (last step)
