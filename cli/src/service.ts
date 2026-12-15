import { Effect, Schema } from "effect";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { executable } from "./harness.ts";
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import { install } from "./install.ts";
import { describeProfile, type Selection } from "./profiles.ts";

const xml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const unit = (value: string) =>
  '"' +
  value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", () => "$$") +
  '"';

interface Definition {
  readonly file: string;
  readonly contents: string;
  readonly check: string[];
  readonly start: readonly string[][];
  readonly stop: readonly string[][];
}

/** Each service has one explicit profile and an absolute executable. No credentials in definitions. */
export function serviceDefinition(
  profile: Selection,
  platform: NodeJS.Platform,
  uid: number,
  sid?: string,
): Definition | ClientFailure {
  const { name, home, bin } = profile;

  if (/[\r\n\0]/.test(bin)) return invalid("Invalid service directory.");
  const command = [bin, "daemon", "--profile", name];
  const label = "run.sidebar." + name;

  if (platform === "linux") {
    const id = label + ".service";

    return {
      file: join(home, ".config", "systemd", "user", id),
      check: ["systemctl", "--user", "is-enabled", "--quiet", id],
      contents: [
        "[Unit]",
        "Description=Sidebar companion",
        "After=network-online.target",
        "[Service]",
        "ExecStart=" + command.map(unit).join(" "),
        "Restart=on-failure",
        "RestartSec=15",
        "UMask=0077",
        "NoNewPrivileges=yes",
        "[Install]",
        "WantedBy=default.target",
        "",
      ].join("\n"),
      start: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", id],
      ],
      stop: [["systemctl", "--user", "disable", "--now", id]],
    };
  }

  if (platform === "darwin") {
    const file = join(home, "Library", "LaunchAgents", label + ".plist");
    const domain = "gui/" + uid;

    return {
      file,
      contents: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<plist version="1.0"><dict>',
        "<key>Label</key><string>" + label + "</string>",
        "<key>ProgramArguments</key><array>",
        ...command.map((arg) => "<string>" + xml(arg) + "</string>"),
        "</array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
        "<key>ThrottleInterval</key><integer>15</integer></dict></plist>",
      ].join("\n"),
      check: ["launchctl", "print", domain + "/" + label],
      start: [["launchctl", "bootstrap", domain, file]],
      stop: [["launchctl", "bootout", domain, file]],
    };
  }

  if (platform === "win32") {
    if (!sid || !/^S-1-\d+(?:-\d+)+$/.test(sid))
      return unavailable("Could not identify the signed-in Task Scheduler user.");
    const user = "<UserId>" + sid + "</UserId>";
    const file = join(profile.directory, "task.xml");
    const task = label + "." + createHash("sha256").update(home).digest("hex").slice(0, 12);

    return {
      file,
      contents: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
        "<Triggers><LogonTrigger><Enabled>true</Enabled>" + user + "</LogonTrigger></Triggers>",
        '<Principals><Principal id="User">' +
          user +
          "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
        "<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>100</Count></RestartOnFailure></Settings>",
        '<Actions Context="User"><Exec><Command>' +
          xml(bin) +
          "</Command><Arguments>daemon --profile " +
          name +
          "</Arguments></Exec></Actions></Task>",
      ].join("\n"),
      check: ["schtasks.exe", "/Query", "/TN", task],
      start: [
        ["schtasks.exe", "/Create", "/TN", task, "/XML", file],
        ["schtasks.exe", "/Run", "/TN", task],
      ],
      stop: [
        ["schtasks.exe", "/End", "/TN", task],
        ["schtasks.exe", "/Delete", "/TN", task, "/F"],
      ],
    };
  }

  return new ClientFailure({
    code: "Unsupported",
    message: "Run sidebar daemon in the foreground on this platform.",
  });
}

/** Scope both the trigger and the task principal to the signed-in Windows account. */
function currentSid() {
  const root = process.env.SystemRoot;

  if (!root || !isAbsolute(root)) return;

  const result = Bun.spawnSync(
    [join(root, "System32", "whoami.exe"), "/user", "/fo", "csv", "/nh"],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
    },
  );

  if (result.exitCode === 0)
    return new TextDecoder().decode(result.stdout).match(/"(S-1-\d+(?:-\d+)+)"\s*$/)?.[1];
}

async function control(command: string[]) {
  const [tool, ...args] = command;
  const program = tool && executable(tool);

  if (!program) throw unavailable("Missing service manager.");

  const child = Bun.spawn([program.binary, ...args], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    timeout: 15000,
  });

  return (await child.exited) === 0;
}

export const ServiceAction = Schema.Literals(["install", "remove", "status"]);

export const service = (profile: Selection, action: string) =>
  Effect.gen(function* () {
    if (!Schema.is(ServiceAction)(action))
      return yield* invalid("Choose service install, remove or status.");
    const windows = process.platform === "win32";
    const absent = { registered: false, managed: false };

    if (windows && action !== "install" && !existsSync(join(profile.directory, "task.xml")))
      return absent;

    const definition = serviceDefinition(
      profile,
      process.platform,
      process.platform === "darwin" ? (process.getuid?.() ?? 0) : 0,
      windows
        ? yield* Effect.try({
            try: currentSid,
            catch: () => unavailable("Could not identify the Task Scheduler user."),
          })
        : undefined,
    );

    if (definition instanceof ClientFailure) return yield* definition;
    const { file, contents, start, stop } = definition;
    const exists = existsSync(file);

    const failure = () =>
      unavailable("Could not change the login service. Check the user service manager and retry.");

    const owned =
      exists &&
      (yield* Effect.tryPromise({
        try: async () => (await readFile(file, "utf8")) === contents,
        catch: failure,
      }));

    const registered =
      owned &&
      action !== "remove" &&
      (yield* Effect.tryPromise({ try: () => control(definition.check), catch: failure }));

    if (action === "status") return { registered, managed: owned };

    if (exists && !owned)
      return yield* new ClientFailure({
        code: "Conflict",
        message: "The login definition was changed outside Sidebar.",
      });

    if (action === "install") {
      yield* describeProfile(profile);
      yield* install(profile);
    }

    return yield* Effect.tryPromise({
      try: async () => {
        if (action === "install") {
          if (registered) return { registered, managed: true };
          await mkdir(profile.directory, { recursive: true, mode: 0o700 });
          await mkdir(dirname(file), { recursive: true, mode: 0o700 });

          if (!exists) await writeFile(file, contents, { flag: "wx", mode: 0o600 });
          let created = false;

          try {
            for (const command of start) {
              if (!(await control(command))) throw failure();
              created = true;
            }
          } catch (error) {
            if (created) {
              for (const command of stop) await control(command).catch(() => false);
            }

            if (!exists) await rm(file, { force: true });
            throw error;
          }

          return { registered: true, managed: true };
        }

        if (exists) {
          for (const command of stop) {
            if (!(await control(command)) && command[1] !== "/End") throw failure();
          }

          await rm(file);

          if (process.platform === "linux") await control(["systemctl", "--user", "daemon-reload"]);
        }

        return absent;
      },
      catch: failure,
    });
  });
