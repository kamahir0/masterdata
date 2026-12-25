// Point git at .githooks so that the checks in docs/workflow.md run on commit.
// npm runs this after every install (the "prepare" script), so it must never
// fail an install and must never touch a repository that is not this one:
// - a source archive is not a git checkout at all;
// - a copy placed inside another repository would otherwise redirect the
//   hooks of that outer repository;
// - on Windows the checks cannot run yet (they are written for sh), and an
//   installed hook would reject every commit.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

// GIT_DIR and friends would make git answer for some other repository.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
const git = (...args) =>
  execFileSync("git", args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

try {
  const top = realpathSync(git("rev-parse", "--show-toplevel"));
  if (process.platform !== "win32" && top === realpathSync(process.cwd()))
    git("config", "core.hooksPath", ".githooks");
} catch {
  // Not a git checkout, or git is not installed: nothing to set up.
}
