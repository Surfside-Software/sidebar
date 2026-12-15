import { bench, cli } from "@hona/strobe";
import { strict as assert } from "node:assert";

const binary = process.platform === "win32" ? "./cli/dist/sidebar.exe" : "./cli/dist/sidebar";

export default bench({
  targets: { sidebar: cli(`${binary} schema --json`, { build: "pnpm build:client" }) },
  cases: {
    "discover commands": {
      primary: "cpu.work",
      metrics: ["run.duration", "memory.peak"],
      async run(ctx) {
        const { code, output } = await ctx.exec();

        assert.equal(code, 0, output);
        assert.match(output, /"sidebar_feedback"/);
      },
    },
  },
});
