// Password rules (keep in sync with passwordProblems() in server.js).
const PASSWORD_RULES = [
  ['At least 8 characters', (pw) => pw.length >= 8],
  ['No more than 15 characters', (pw) => pw.length <= 15],
  ['At least 4 letters or numbers', (pw) => (pw.match(/[A-Za-z0-9]/g) || []).length >= 4],
  ['At least 1 uppercase letter', (pw) => /[A-Z]/.test(pw)],
  ['At least 1 symbol, like ! @ # ? -', (pw) => /[^A-Za-z0-9\s.,]/.test(pw)],
  ['No commas or periods', (pw) => !/[.,]/.test(pw)],
];

const passwordValid = (pw) => PASSWORD_RULES.every(([, test]) => test(pw));

// Fills `container` with the shared "new password" fields from #password-fields
// and wires them up. Returns helpers to read and check the values.
function mountPasswordFields(container) {
  container.replaceChildren(document.getElementById('password-fields').content.cloneNode(true));
  const q = (sel) => container.querySelector(sel);
  const pw = q('.pf-password');
  const confirm = q('.pf-confirm');
  const rules = q('.pf-rules');
  const match = q('.pf-match');

  const items = PASSWORD_RULES.map(([label]) => {
    const li = document.createElement('li');
    li.textContent = label;
    rules.append(li);
    return li;
  });

  function update() {
    const v = pw.value;
    PASSWORD_RULES.forEach(([, test], i) => {
      items[i].className = v ? (test(v) ? 'ok' : 'bad') : '';
    });
    const showMatch = confirm.value.length > 0;
    match.hidden = !showMatch;
    if (showMatch) {
      const same = confirm.value === v;
      match.textContent = same ? 'Passwords match' : 'Passwords do not match';
      match.className = 'pf-match ' + (same ? 'ok' : 'bad');
    }
  }
  pw.addEventListener('input', update);
  confirm.addEventListener('input', update);

  // Show / hide both password boxes together.
  q('.pf-show').addEventListener('click', (e) => {
    const show = pw.type === 'password';
    pw.type = confirm.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Hide' : 'Show';
  });

  // The little "i" next to the clue box.
  const info = q('.pf-info-text');
  q('.pf-info').addEventListener('click', () => (info.hidden = !info.hidden));

  return {
    get password() { return pw.value; },
    get clue() { return q('.pf-clue').value.trim(); },
    // Returns an error message, or null if everything is fine.
    check() {
      if (!passwordValid(pw.value)) return 'Your password does not meet all the rules.';
      if (confirm.value !== pw.value) return 'The two passwords do not match.';
      const clue = q('.pf-clue').value.trim();
      if (clue && clue.toLowerCase().includes(pw.value.toLowerCase())) return "Your clue can't contain your password.";
      if (!q('.pf-ack').checked) return 'Please confirm that you will remember your password.';
      return null;
    },
    reset() {
      container.querySelectorAll('input').forEach((i) => (i.type === 'checkbox' ? (i.checked = false) : (i.value = '')));
      update();
    },
  };
}

// Show/hide toggle for a single password box (used on the login form).
function bindShowToggle(button, input) {
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? 'Hide' : 'Show';
  });
}
