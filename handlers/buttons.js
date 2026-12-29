const voice = require('@discordjs/voice');

const {
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const Components = require('../class/Components.class');
const ServerQueue = require('../class/ServerQueue.class');

const NEXT_REPEAT = {
  [ServerQueue.repeat_off]: ServerQueue.repeat_all,
  [ServerQueue.repeat_all]: ServerQueue.repeat_single,
  [ServerQueue.repeat_single]: ServerQueue.repeat_off
};

function set_active(button, is_active) {
  button.setStyle(is_active ? ButtonStyle.Primary : ButtonStyle.Secondary);
}

function pause(interaction, queue, button) {
  const { status } = queue.player.state;

  if (status === voice.AudioPlayerStatus.Playing) {
    set_active(button, true);
    queue.player.pause();
  } else if (status === voice.AudioPlayerStatus.Paused) {
    set_active(button, false);
    queue.player.unpause();
  }

  queue.update_queue(interaction);
}

function skip(interaction, queue) {
  if (queue.song?.radio) queue.songs.shift();
  else queue.advance();

  queue.stream_song(interaction);
}

function stop(interaction, queue) {
  queue.songs = [];
  queue.prepared_songs.clear();
  queue.player.unpause();
  queue.repeat = ServerQueue.repeat_off;

  Components.queue_button_ids.forEach(id => set_active(queue.queue_message.get_button(id), false));
  queue.stream_song(interaction);
}

function repeat(interaction, queue, button) {
  queue.repeat = NEXT_REPEAT[queue.repeat];
  set_active(button, queue.repeat !== ServerQueue.repeat_off);
  queue.update_queue(interaction);
}

function shuffle(interaction, queue) {
  if (!queue.songs.length) return;

  const [current_song, ...next_songs] = queue.songs;
  const shuffled_songs = next_songs
    .map(song => ({ song, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ song }) => song);

  queue.songs = [current_song, ...shuffled_songs];
  queue.reset_prepared_songs();
  queue.update_queue(interaction);
}

function radio(interaction) {
  return interaction.reply({ components: [Components.stationRow], flags: MessageFlags.Ephemeral });
}

function download(interaction) {
  return interaction.client.commands.get('download').execute(interaction);
}

const buttons = { pause, skip, stop, repeat, shuffle, radio, download };

module.exports = function handle_button(interaction) {
  const { customId } = interaction;
  if (!Object.hasOwn(buttons, customId)) return;

  const queue = ServerQueue.queueMap.get(interaction.guildId);

  if (Components.queue_button_ids.includes(customId)) {
    const voice_channel = interaction.member?.voice?.channel;
    if (!ServerQueue.check_user_queue(queue, voice_channel, interaction)) return;
    if (!queue) return interaction.reply({ content: 'Nothing is playing.', flags: MessageFlags.Ephemeral });
  }

  const button = queue?.queue_message?.get_button(customId);
  return buttons[customId](interaction, queue, button);
}
