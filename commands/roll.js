const {
  SlashCommandBuilder,
  codeBlock,
  MessageFlags
} = require('discord.js');

const DiceRoller = require('../class/DiceRoller.class');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Dice roll.')
    .addStringOption(option =>
      option.setName('dice')
        .setDescription("Dice's to roll.")
        .setRequired(true)),
  execute(interaction) {
    const dice = interaction.options.getString('dice');

    try {
      const { total, expression, rolls } = DiceRoller.roll(dice);
      return interaction.reply(codeBlock('prolog', `# ${total}\nDetails:['${expression}' (${rolls.join(' ')})]`));
    } catch (error) {
      return interaction.reply({
        content: `> **Roll**: \`${dice.slice(0, 200)}\`.\n${error.message}`,
        flags: MessageFlags.Ephemeral
      });
    }
  }
}
