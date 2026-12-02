// The 30 profile pictures: an emoji on a soft background colour.
// The server stores only the index (0-29), so keep this order stable.
const AVATARS = [
  ['🦊', '#fde2c8'], ['🐼', '#e5e7eb'], ['🐸', '#d1fae5'], ['🐙', '#fbcfe8'], ['🦁', '#fef3c7'],
  ['🐧', '#dbeafe'], ['🐨', '#e0e7ff'], ['🐯', '#fed7aa'], ['🐵', '#f5e1d0'], ['🐰', '#fce7f3'],
  ['🐻', '#ede0d4'], ['🐶', '#fef9c3'], ['🐱', '#e0f2fe'], ['🦉', '#ecfccb'], ['🐢', '#bbf7d0'],
  ['🦄', '#f3e8ff'], ['🐳', '#cffafe'], ['🦋', '#c7d2fe'], ['🐝', '#fef08a'], ['🐞', '#fee2e2'],
  ['🦀', '#ffe4e6'], ['🐬', '#bae6fd'], ['🦒', '#fde68a'], ['🐘', '#d6d3d1'], ['🦔', '#f5f5f4'],
  ['🐮', '#f1f5f9'], ['🐷', '#fbcfe8'], ['🐔', '#ffedd5'], ['🦜', '#a7f3d0'], ['🌵', '#d9f99d'],
];

// Build an avatar element. size: 'sm' | 'md' | 'lg' | 'xl'
function avatarEl(index, size = 'md') {
  const [emoji, bg] = AVATARS[index] || AVATARS[0];
  const el = document.createElement('span');
  el.className = `avatar ${size}`;
  el.style.background = bg;
  el.textContent = emoji;
  el.setAttribute('aria-hidden', 'true');
  return el;
}
