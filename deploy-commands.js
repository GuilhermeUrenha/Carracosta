const fs = require('node:fs');
const path = require('node:path');
const { REST, Routes } = require('discord.js');
require('dotenv').config();

const commands_path = path.join(__dirname, 'commands');
const commands = fs.readdirSync(commands_path)
  .filter(file => file.endsWith('.js'))
  .map(file => require(path.join(commands_path, file)).data.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.token);

async function deploy() {
  try {
    console.log(`[Refreshing ${commands.length} application (/) commands.]`);
    const data = await rest.put(Routes.applicationCommands(process.env.clientId), { body: commands });
    console.log(`[Reloaded ${data.length} application (/) commands.]`);
  } catch (error) {
    console.error(error);
  }
}

deploy();
