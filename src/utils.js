export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function escapeHtml(text = '') {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function fullName(user) {
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || 'there';
}

export function mention(user) {
  return `<a href="tg://user?id=${user.id}">${escapeHtml(fullName(user))}</a>`;
}

/** Fill {mention} {name} {username} {chat} {id} placeholders. */
export function renderTemplate(template, { user, chat }) {
  return template
    .replaceAll('{mention}', mention(user))
    .replaceAll('{name}', escapeHtml(fullName(user)))
    .replaceAll('{username}', user.username ? `@${user.username}` : escapeHtml(fullName(user)))
    .replaceAll('{chat}', escapeHtml(chat.title ?? 'the chat'))
    .replaceAll('{id}', String(user.id));
}

export function formatTime(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
}
