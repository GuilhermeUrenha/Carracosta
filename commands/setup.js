const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  MessageFlags
} = require('discord.js');

const Components = require('../class/Components.class');
const QueueMessage = require('../class/QueueMessage.class');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('channel setup.')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const { guild } = interaction;
    const { channelId, messageId } = Components.guildMap.get(guild.id) ?? {};

    let channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
    let message = channel ? await channel.messages.fetch(messageId).catch(() => null) : null;

    if (!message) {
      if (!channel) channel = await guild.channels.create(Components.channel_config);
      message = await channel.send(Components.setup(interaction));

      Components.guildMap.set(guild.id, { channelId: channel.id, messageId: message.id });
      Components.save_guilds_map();
      new QueueMessage(guild, message);
    }

    await interaction.editReply(`<#${channel.id}>`);
  }
}
