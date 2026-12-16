# lanchat.

A lightweight, text-only, real-time chat for devices on the same local network. The connection is encrypted with HTTPS. It has no dependencies; you only need Node.js, plus OpenSSL to create the certificate, which comes with Git for Windows.

## Requirements

- **Node.js:** download it from nodejs.org if you don't have it. To check, run `node --version`.
- **OpenSSL:** used to create the HTTPS certificate. It comes with Git for Windows. Without it, lanchat. still runs, but over unencrypted HTTP.

## Run

```
npm start
```

The server prints addresses such as `https://192.168.1.20:3000`. Open one in a browser on any phone or computer connected to the same Wi-Fi. To use a different port, set the `PORT` environment variable.

### HTTPS
- **Certificate:** on first start, the server creates its own certificate in `certs/` using OpenSSL. It's recreated automatically if this computer's network address changes or the certificate is within 30 days of expiring.
- **Browser warning:** the certificate is self-signed, not issued by a public authority, so each browser shows a warning the first time, such as "Your connection is not private". Click **Advanced**, then **Proceed** or **Continue**. You only need to do this once per browser.
- **Fingerprint:** to confirm you're really connected to your own computer and not an impostor, compare the certificate's SHA-256 fingerprint in the browser (click the warning or padlock, then the certificate details) with the one the server prints on startup. They must match.
- **http:// addresses:** typing `http://` instead of `https://` redirects automatically.
- **No OpenSSL:** if OpenSSL can't be found, the server falls back to unencrypted HTTP and prints a warning. Set the `OPENSSL` environment variable to the path of `openssl.exe` to point it at a specific copy.
- **Turning HTTPS off:** set `HTTPS=off` to run plain HTTP on purpose, for example for testing.

## Features

### Accounts
- **Create account:** enter a username, a display name and a password, plus an optional clue. You get a unique 6-character ID, for example `K7Q-2MX`, that others use to find you, and a randomly chosen profile picture.
- **Username:** what you log in with. 3 to 20 characters: letters, numbers, `_` or `-`. Each username can belong to only one account, and capital letters don't count as different (`Ama` and `ama` are the same). It can't be changed later. It's private: other people only see your display name and your ID.
- **Log in:** on the **Log in** tab, enter your username and your password. Capital letters in the username don't matter. You can be logged in on several devices at once.
- **Log out:** on your profile page, click **Log out**. Before you can log out, you're asked to copy your ID, or to tick a box confirming you've saved it, so you don't lose the ID people use to find you. Logging out ends only that device's session. Other tabs of the same browser log out with it.
- **Delete account:** on your profile page, click **Delete account**. A warning explains that your unique ID will be lost and could be given to a new user who signs up later, and that your username becomes available too. You must tick "I understand this can't be undone" before the delete button works. Deleting permanently removes your account from the server, logs out every device you were signed in on, and returns you to the sign-up screen.
- **Login limit:** after 20 failed login attempts in 5 minutes, across any accounts, that device must wait before trying again.

### Passwords
- **Rules:** 8 to 15 characters, at least 4 letters or numbers, at least 1 uppercase letter and at least 1 symbol (such as `! @ # ? -`). Commas and periods are not allowed. While you type, a checklist shows which rules you meet. You type the password twice to confirm it.
- **Stored safely:** passwords are never saved as text. The server keeps only a salted scrypt hash, a one-way scramble that can't be turned back into the password, even by someone holding `data.json`.
- **No "forgot password":** nobody can reset or look up a password. The sign-up form says so, and you must tick "I understand and will remember my password" before creating the account.
- **Wrong passwords:** wrong passwords are counted per account. A correct login resets the count to zero.
  - After 3, 6 and 9 wrong passwords in a row, a pop-up warns how many tries are left and that the 10th will delete the account.
  - On the **10th wrong password in a row, the account is permanently deleted**, exactly as if its owner had deleted it. Their messages are blanked and their chat partners are notified.
- **Clue (optional):** a short hint, up to 80 characters, set when creating the account. Click the **i** next to the clue box to see what it's for. The clue is shown on the login screen after 3 wrong passwords, in the pop-up and under the password box. It can't contain the password itself.
- **Older accounts:** accounts created before usernames or passwords existed are asked to choose a username, and set a password if they have none, the next time they open the app on a device where they're still logged in. Until then, they can't log in on a new device.

### Profile
Click your name at the top of the sidebar to open your profile. It shows:
- **Profile picture:** click **Change picture** and choose one of 30 pictures. Your choice is saved on the server, so it comes back when you log in again.
- **Name:** edit it and click **Save**.
- **Unique ID:** with a **Copy** button.
- **Username:** shown for reference. It can't be changed.
- **IP address:** your device's address as the server sees it. It's hidden until you click **Reveal**.

Name and picture changes appear immediately for everyone you chat with.

### Chatting
- **Finder:** type someone's ID and press **Open**. If you've talked to them before, your earlier chat opens; otherwise a new one starts.
- **Real time:** messages arrive instantly. Messages sent to someone who is offline are waiting for them when they reconnect.
- **Chat list:** shows each person's picture, an online dot, the last message and an unread count. The browser tab title shows your total unread messages.
- **Composer:** **Enter** sends; **Shift+Enter** adds a new line.
- **Typing indicator:** while someone types to you, "typing…" appears under their name and in the chat list. In a group it says who, for example "Ama is typing…". It disappears a few seconds after they stop.
- **Read receipts:** each message you send shows one tick when it's sent and two ticks once it's been seen. In a group, two ticks means everyone in the group has seen it. Hover over the ticks to see who has.

### Groups
- **Create:** click **New group** under the finder and give it a name. You get a group ID such as `G-K7Q-2MX`: a **G** followed by 6 characters, so it never looks like a person's ID.
- **Join:** type the group ID into the finder and press **Open**. You see the group's name and how many members it has. Click **Join group** to read and send messages, including everything sent before you joined.
- **In the chat:** each person's name appears above their messages. Notices show when someone creates the group, joins, leaves, renames it or deletes their account.
- **Group info:** click the **i** in the top-right of the group's chat. It shows the group ID with a **Copy** button and the members, with who's online. Any member can rename the group there. Groups hold up to 50 members.
- **Leave:** in **Group info**, click **Leave group**. You can rejoin later with the group ID. When the last member leaves, the group and all its messages are permanently deleted.
- **Who can join:** anyone on the network who has the group ID. Only share it with people you want in the group.

### When someone deletes their account
- **Messages removed:** everything they sent is erased from the server. In your chat with them, their messages show as blank bubbles. Messages you sent them stay visible to you.
- **Notice:** a notice appears in the chat: "*Name* deleted their account. Their messages have been removed." It counts as an unread message. If you're online when it happens, you also get a pop-up.
- **Chat stays:** the chat remains in your list, greyed out and marked "Deleted their account". You can't send messages to it.
- **ID freed:** their old ID is no longer shown and no longer finds them. If a new user is later given that ID, it starts as a completely separate, empty chat.
- **In groups:** they leave every group they were in. Their group messages become blank bubbles under their name, and the group gets the same notice.

### Interface
- **Light and dark mode:** a switch in the top-right corner of every screen. It starts on your system setting and follows it when the system changes. Once you flip it, your choice is remembered on that device and used in every tab until you flip it again.
- Works on phones: the chat list and conversation each take the full screen, with a back button.

## Files

| File | What it does |
| --- | --- |
| `server.js` | Web server, accounts, sessions and live message delivery |
| `public/index.html` | Page layout |
| `public/style.css` | Styling, including light and dark themes |
| `public/app.js` | Browser logic |
| `public/avatars.js` | The 30 profile pictures |
| `public/password.js` | Password rules, live checklist and the shared password fields |
| `public/theme.js` | The light and dark mode switch |
| `public/lanchat-black.svg`, `public/lanchat-white.svg` | The logo: black for light mode, white for dark mode |
| `data.json` | Users, groups and messages, encrypted. Created automatically. |
| `data.key` | The key that encrypts `data.json`, created automatically. Don't share it. |
| `certs/` | The HTTPS certificate and private key, created automatically. Don't share the key. |

## Notes

- **Saved data:** chats, groups and users are saved in `data.json` next to the server. Delete that file to reset everything.
- **Encrypted saved data:** `data.json` is encrypted with AES-256-GCM, so names, messages and everything else in it can't be read from the file on its own, for example if it's copied or backed up somewhere. The key is in `data.key`, which the server creates the first time it starts. A `data.json` from an older version is encrypted automatically the next time the server starts.
  - **Keep `data.key` safe:** without it, `data.json` can't be opened and every account and message is lost. When you back up `data.json`, back up `data.key` with it, but keep both private.
  - **What it doesn't protect against:** anyone who can open both files on this computer, such as someone with access to your Windows account, can still read the data. The server also shows messages to the people they were sent to, as before.
  - **If it won't start:** if `data.key` is missing or doesn't match `data.json`, the server stops with a message instead of starting empty, so your data is never overwritten.
- **Security:** your ID is public, since you share it so people can find you, but you log in with your username, which other users never see. Anyone who knows or guesses your username can still type 10 wrong passwords and trigger the automatic deletion of your account, so avoid an obvious one. Your clue is also visible to anyone who gets 3 passwords wrong.
- **Encryption:** all traffic, including passwords and messages, is encrypted with HTTPS (TLS 1.3). Passwords are also hashed when stored, and the whole of `data.json` is encrypted (see above).
- **Firewall:** if other devices can't connect, allow Node.js through Windows Firewall on private networks.
- **Campus or public Wi-Fi:** these networks often block devices from reaching each other. A phone hotspot works as an alternative.

## Copyright

© 2026 Okine Nana Kwame. All rights reserved.
