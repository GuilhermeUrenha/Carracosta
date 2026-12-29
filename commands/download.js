const {
  SlashCommandBuilder,
  AttachmentBuilder,
  MessageFlags,
  InteractionContextType
} = require('discord.js');

const fs = require('node:fs');
const ServerQueue = require('../class/ServerQueue.class');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('download')
    .setDescription('Download the current\'s queue song.')
    .setContexts(InteractionContextType.Guild),
  execute(interaction) {
    const queue = ServerQueue.queueMap.get(interaction.guildId)

    let invalid = false;
    if (!queue) invalid = 'No set queue to download from.';
    else if (!queue.song) invalid = 'No current song to download from.';
    else if (queue.song.radio) invalid = 'Currently playing radio.';

    if (invalid) {
      return interaction.reply({
        content: invalid,
        flags: MessageFlags.Ephemeral
      });
    }

    if (!fs.existsSync(queue.song.file)) {
      return interaction.reply({
        content: 'The song is still downloading. Try again in a moment.',
        flags: MessageFlags.Ephemeral
      });
    }

    const file_name = queue.song.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || 'song';
    const attachment = new AttachmentBuilder(queue.song.file, { name: `${file_name}.opus` });
    return interaction.reply({
      files: [attachment],
      flags: MessageFlags.Ephemeral
    });
  }
}