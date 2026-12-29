const voice = require('@discordjs/voice');

const {
  EmbedBuilder,
  ButtonStyle,
} = require('discord.js');

const Components = require('./Components.class.js');

const MAX_LIST_LENGTH = 1800;
const MAX_DESCRIPTION_LENGTH = 4096;

// Same order as the repeat modes in ServerQueue: off, all, single.
const REPEAT_LABELS = [null, 'Looping queue.', 'Looping current.'];

// Builds the message that shows the queue and the current song.
module.exports = class QueueView {
  static render(queue) {
    const { song, queue_message } = queue;

    const radio_button = queue_message.get_button('radio');
    radio_button.setStyle(song?.radio ? ButtonStyle.Primary : ButtonStyle.Secondary);

    return {
      content: QueueView.queue_list(queue.songs),
      embeds: [QueueView.embed(queue)],
      components: queue_message.rows
    };
  }

  static queue_list(songs) {
    const next_songs = songs.slice(1);
    if (!next_songs.length) return Components.queueTitle + Components.queueEmpty;

    const lines = next_songs.map((song, i) => `\n${i + 1}\\. ${song.title} \u2013 [${song.dur_raw}]`);
    const text = Components.queueTitle + lines.reverse().join('');
    if (text.length <= MAX_LIST_LENGTH) return text;

    // The next songs are at the end, so a long list is cut from the start.
    const visible_text = text.slice(-MAX_LIST_LENGTH);
    const first_line = visible_text.indexOf('\n');
    return Components.queueTitle + Components.queueLimit + visible_text.slice(first_line);
  }

  static embed(queue) {
    const { song } = queue;
    const [current_embed] = queue.message.embeds;

    const embed = EmbedBuilder.from(current_embed)
      .setTitle('No Song')
      .setDescription(null)
      .setThumbnail(null)
      .setImage(Components.defaultImage)
      .setFooter({
        text: QueueView.footer(queue),
        iconURL: queue.guild.client.user.displayAvatarURL()
      });

    if (!song) return embed;

    embed.setTitle(song.radio ? `Station: ${song.title}` : `[${song.dur_raw}] - ${song.title}`);
    embed.setImage(song.thumb);
    if (song.chapters.length) embed.setThumbnail(song.thumb);

    const description = QueueView.description(song, queue.position);
    if (description) embed.setDescription(description.slice(0, MAX_DESCRIPTION_LENGTH));

    return embed;
  }

  static footer({ songs, song, repeat, player }) {
    const parts = [`${songs.length} songs in queue.`];

    if (REPEAT_LABELS[repeat]) parts.push(REPEAT_LABELS[repeat]);
    if (song?.radio) parts.push('Playing Radio. ');
    if (player.state.status === voice.AudioPlayerStatus.Paused) parts.push('Paused.');

    return parts.join('  |  ');
  }

  static description(song, position) {
    let description = song.radio ? '' : QueueView.progress_bar(song, position);

    if (song.chapters.length) {
      const chapters = song.chapters.map(({ timestamp, title }) => `[${timestamp}] - ${title}`);
      chapters[song.chapter_index] = `**${chapters[song.chapter_index]}**`;
      description += '\n' + chapters.join('\n');
    }

    return description;
  }

  static progress_bar(song, position) {
    const { line } = Components.emotes;
    const mark_length = song.dur_sec * 1000 / song.progress_marks.length;
    const last = song.progress_marks.length - 1;

    return song.progress_marks.map((mark, i) => {
      const is_current = position >= mark && position < mark + mark_length;

      if (is_current) {
        if (i === 0) return line.pin_start;
        return i === last ? line.pin_end : line.pin;
      }

      if (position > mark) return i === 0 ? line.start : line.live;
      if (position < mark) return i === last ? line.end : line.dead;
      return '';
    }).join('');
  }
}
