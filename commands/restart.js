const {
  SlashCommandBuilder,
  MessageFlags
} = require('discord.js');

const Components = require('../class/Components.class');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('restart')
    .setDescription('Restart the client.'),
  async execute(interaction) {
    if (!await Components.is_owner(interaction))
      return interaction.reply({ content: 'Owner only.', flags: MessageFlags.Ephemeral });

    console.log('[Exit.]');
    await interaction.reply('`[Exit.]`');
    await interaction.client.destroy();
    process.exitCode = 0;
    process.exit(0);
  }
}
