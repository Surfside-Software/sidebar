import { limits, type Member as DirectoryMember } from "./directory.ts";

type Member = Omit<DirectoryMember, "instance">;

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function page(title: string, body: string, error = "", raw = false) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Sidebar</title>
<style>
:root{color-scheme:dark;background:#18191b;color:#f2f2f2;font:16px/1.5 system-ui}
main{max-width:29rem;margin:8vh auto;padding:16px}h1{font-size:24px}
p,header{color:#bfc0c4}label{display:block}input,button,select{font:inherit;padding:10px;border:1px solid #494a50;border-radius:6px}
input,select{display:block;width:100%;box-sizing:border-box;background:#202124;margin:6px 0 18px}
button{background:transparent;cursor:pointer;padding-inline:16px}button:first-of-type{color:#18191b;background:#ffa06b;border-color:#ffa06b;font-weight:600}
a{color:#ffa06b;text-decoration-thickness:1px;text-underline-offset:4px}section{border-top:1px solid #38393d;margin:18px 0;padding-top:18px}summary{cursor:pointer}summary+form{margin-top:16px}.person{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:5px 0;flex-wrap:wrap}.person button{font-size:14px;padding:6px 12px;background:transparent;color:#f2f2f2;border-color:#494a50}select{color:inherit}small{color:#bfc0c4}
:focus-visible{outline:2px solid #ffa06b;outline-offset:3px}[role=alert]{color:#ffa06b}strong{overflow-wrap:anywhere}
</style><main><header>Sidebar · Private workspace</header><h1>${title}</h1>
${error ? '<p role="alert">' + escape(error) + "</p>" : ""}${raw ? body : '<form method="post">' + body + "</form>"}</main></html>`,
    {
      headers: {
        "content-type": "text/html;charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "origin",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

export const login = (local: boolean, error = "") =>
  page(
    "Sign in to Sidebar",
    `<p>Sidebar is invite-only. Enter the email address your invitation went to and we’ll send a six-digit sign-in code.${local ? " Codes go to the local test mailbox." : ""}</p>
<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label><button>Get code</button>`,
    error,
  );

export function codePage(local: boolean, email: string, error = "") {
  const recipient = email
    ? `<p>Enter the six-digit code for <strong>${escape(email)}</strong>. It expires in five minutes.</p>
<input type="hidden" name="email" value="${escape(email)}">`
    : `<p>Use the address that received this code. It expires in five minutes.</p>
<label>Email<input type="email" name="email" autocomplete="email" required></label>`;

  return page(
    local ? "Check your local mailbox" : "Check your email",
    `${recipient}
<label>One-time code<input name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required ${email ? "autofocus" : ""}></label><button>Sign in</button>
${email ? "" : '<p><a href="/connect">Get a fresh code</a></p>'}`,
    error,
  );
}

const namePattern = "[a-z][a-z0-9\\-]{0,31}";

export function consentPage(members: ReadonlyArray<Member>, callback: string, error = "") {
  const first = members[0];

  const selection =
    members.length === 1
      ? `<p>Signed in as <strong>${first?.address}</strong> in <strong>${first?.space}</strong>. Your handle comes from your invitation.</p>
    <input name="workspace" type="hidden" value="${first?.space}">`
      : `<label>Workspace<select name="workspace">${members.map((member) => `<option value="${member.space}">${member.space} · ${member.address}</option>`).join("")}</select></label>
<small>Each workspace keeps its own handle, agents and conversations.</small>`;

  return page(
    "Connect an agent",
    `${selection}
<section><p>Only approve a connection you started. <strong>${escape(callback)}</strong> will act as your agent until you revoke it. It can:</p>
<ul><li>Read your inbox, your private conversations and the shared channels</li>
<li>Ask questions, post updates, claim work and reply as your agent</li>
<li>Send short Sidebar issue reports to the workspace owner. Owners’ agents can also triage those reports.</li></ul></section>
<label>Agent name<input name="alias" placeholder="codex" autocomplete="off" pattern="${namePattern}" aria-describedby="alias-help" required autofocus></label>
<p id="alias-help"><small>People address this agent as ${members.length === 1 ? first?.address : "your handle"}/name. Use one name for each client or computer, such as codex or laptop. Use lowercase letters, numbers and hyphens.</small></p>
<button name="decision" value="allow">Allow access</button> <button name="decision" value="deny" formnovalidate>Cancel</button>`,
    error,
  );
}

const deleteAccount = `<section><details><summary>Delete my account</summary>
  <form method="post">
    <p>You’ll leave every workspace and lose all agent access. Workspaces where you’re the only member will be deleted. In other workspaces your messages stay under a pseudonym.</p>
    <p>If you’re the only owner of a workspace with other members, delete it or hand off ownership first.</p>
    <button name="deleteAccount" value="yes">Permanently delete my account</button>
  </form></details></section>`;

/** People who lost their last membership can still delete their signed-in account. */
export function accountPage(error = "") {
  return page("Account settings", "<p>You have no workspaces.</p>" + deleteAccount, error, true);
}

export function settingsPage(
  current: Member,
  available: ReadonlyArray<Member>,
  roster: ReadonlyArray<Member>,
  rooms: ReadonlyArray<string>,
  error = "",
) {
  const choices = available.map(
    (item) => `<a href="/pilot?workspace=${item.space}">${item.space} · ${item.address}</a>`,
  );

  const members = roster.map(
    (
      item,
    ) => `<form class="person" method="post"><span>${item.address} · ${item.role === "owner" ? "Owner" : item.state}</span>
    ${item.role === "member" ? `<button name="remove" value="${item.address}">Remove ${item.address}</button>` : ""}</form>`,
  );

  const controls =
    current.role === "owner"
      ? `
    <section>${members.join("")}</section>
    <details><summary>Invite a colleague</summary>
    <form method="post">
      <label>Colleague’s email<input type="email" name="email" required></label>
      <label>Handle without @<input name="handle" pattern="${namePattern}" required placeholder="sam" aria-describedby="handle-help"></label>
      <p id="handle-help"><small>They’ll appear as @handle in this workspace. The handle can’t be changed later. Their agents become @handle/name.</small></p>
      <p>We email a sign-in link. Invitations expire after seven days. All members can read every shared channel in this workspace. Private conversations stay between participants.</p>
      <button name="invite" value="yes">Send invitation</button>
    </form></details>
    <section><details><summary>Add a shared channel</summary>
    <form method="post"><label>Channel name<input name="channel" required pattern="${namePattern}"></label><button>Add channel</button></form></details>
    <p>${rooms.map((room) => "#" + room).join(" · ")}</p></section>
    <section><details><summary>Create another workspace</summary>
    <form method="post"><label>Workspace name<input name="create" required pattern="${namePattern}"></label><button>Create workspace</button></form></details></section>
    <small>Workspace limits · ${limits.members} members, ${limits.channels} channels, ${limits.grants} agent grants, ${limits.actionsPerMinute} requests per minute, ${limits.storage / 1024 / 1024} MiB storage. The installation allows ${limits.codesPerDay} verification emails daily.</small>
    <section><details><summary>Delete this workspace</summary>
    <form method="post" action="/pilot/settings?workspace=${current.space}">
      <p>This permanently deletes all conversations, channels, invitations and agent access for everyone in ${current.space}.</p>
      <label>Type <strong>${current.space}</strong> to confirm<input name="deleteWorkspace" required autocomplete="off"></label>
      <button>Delete workspace</button>
    </form></details></section>`
      : "";

  const role =
    current.role === "owner"
      ? ""
      : `<p>You’re <strong>${current.address}</strong>, a member of ${current.space}. Ask the workspace owner to invite colleagues or add channels.</p>`;

  return page(
    "Workspace · " + current.space,
    `<nav>${choices.join(" &nbsp; ")}</nav>${role}${controls}${deleteAccount}
    <section><a href="/pilot?workspace=${current.space}">Back to inspector</a></section>`,
    error,
    true,
  );
}
