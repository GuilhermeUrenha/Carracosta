const {
	SlashCommandBuilder,
	codeBlock,
	MessageFlags
} = require('discord.js');
const util = require('util');
const Components = require('../class/Components.class');

module.exports = {
	data: new SlashCommandBuilder()
		.setName('eval')
		.setDescription('Js coding.')
		.addStringOption(option =>
			option.setName('code')
				.setDescription('Code to execute.')
				.setRequired(true)),
	async execute(interaction) {
		if (!await Components.is_owner(interaction))
			return interaction.reply({ content: codeBlock('fix', '[Owner perms.]'), flags: MessageFlags.Ephemeral });

		try {
			const code = interaction.options.getString('code');
			let evaled = eval(String(code)); //global.eval
			if (util.inspect(evaled).length > 1900)
				evaled = util.inspect(evaled).substring(0, 1950) + '\n[...]';
			else
				evaled = util.inspect(evaled);

			interaction.reply(codeBlock('js', code) + codeBlock('js', evaled));
		} catch (err) {
			interaction.reply({
				content: `${codeBlock('ml', err)}`,
				flags: MessageFlags.Ephemeral
			});
		}
	}
}