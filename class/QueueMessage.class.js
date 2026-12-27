const fs = require('node:fs');

const {
  ChannelType,
  PermissionsBitField,
} = require('discord.js');

const Components = require('./Components.class.js');

module.exports = class QueueMessage {
  static messageMap = new Map();
  disabled = true;
  rows = Components.new_queue_rows();

  constructor(guild, message = null) {
    this.guild = guild;
    this.message = message;
    this.channel = null;

    this.init_channel();
    QueueMessage.messageMap.set(this.guild.id, this);
  }

  get_button(custom_id) {
    return this.rows.flatMap(row => row.components).find(button => button.data.custom_id === custom_id);
  }

  enable_buttons() {
    this.disabled = false;
    Components.queue_button_ids.forEach(id => this.get_button(id).setDisabled(false));
    this.message.edit({ components: this.rows });
  }

  reset_buttons() {
    this.disabled = true;
    this.rows = Components.new_queue_rows();
  }

  async init_channel() {
    const current_guild = Components.guildMap.get(this.guild.id);
    const channels = await this.guild.channels.fetch();
    this.channel = channels.get(current_guild.channelId);
  }

  async get_message() {
    const { channelId, messageId } = Components.guildMap.get(this.guild.id) ?? {};
    if (!channelId) return null;

    const channel = await this.guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return null;

    return channel.messages.fetch(messageId).catch(() => null);
  }

  async refresh_message() {
    this.message = await this.get_message();
    return this.message;
  }

  static delete_message_timeout(message) {
    global.setTimeout(() => message.delete().catch(console.error), 5000);
  }

  static async reset_setups(guilds) {
    const setups = Array.from(Components.guildMap.entries());
    await Promise.all(setups.map(([guildId, ids]) => QueueMessage.reset_setup(guilds.get(guildId), ids)));
  }

  static async reset_setup(guild_obj, { channelId, messageId }) {
    if (!guild_obj) return;

    try {
      const guild = await guild_obj.fetch();
      const channels = await guild.channels.fetch();
      const channel = channels.get(channelId);
      if (channel?.type !== ChannelType.GuildText) return;

      const messages = await channel.messages.fetch();
      const message = messages.get(messageId);
      if (!message) return;

      new QueueMessage(guild, message);
      await message.edit(Components.setup(message));

      const permissions = channel.permissionsFor(message.client.user);
      if (permissions?.has(PermissionsBitField.Flags.ManageMessages)) {
        const messages_delete = messages.filter(msg => msg.id !== messageId);
        channel.bulkDelete(messages_delete, true).catch(console.error);
      }
    } catch (error) {
      console.error(`Could not reset the setup of guild ${guild_obj.id}:`, error.message);
    }
  }

  static guild_file_handler(client) {
    fs.watchFile(Components.guild_path, async function (curr, prev) {
      if (prev.mtime !== curr.mtime) {
        console.log('\n[Guilds Refresh.]');
        const guilds = await client.guilds.fetch();

        const guild_refresh = Components.load_guilds_map();
        Components.guildMap.clear();

        for (const [guildId, ids] of guild_refresh) {
          Components.guildMap.set(guildId, ids);

          if (!QueueMessage.messageMap.has(guildId) && guilds.has(guildId)) {
            const guild = await guilds.get(guildId).fetch();
            new QueueMessage(guild);
          }
        }

        for (const queue_message of QueueMessage.messageMap.values()) {
          await queue_message.refresh_message();
        }
      }
    });
  }
}