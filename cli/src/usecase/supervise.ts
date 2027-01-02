import { Reason, ReportSchema, type AgentRole } from "../domain/agent-report.ts";
import {
  type Change,
  type CommitSha,
  type FactoryBranch,
  type Merge,
  type PullNumber,
  type PullRequest,
  type PullRequestText,
  type PullRequestUrl,
  type PullTitle,
  type Push,
  type Repository,
} from "../domain/delivery.ts";
import { FactoryConfig, type AgentModel, type SlotId } from "../domain/factory-config.ts";
import type { AssignmentKind, Holding, OccupancyId, Run, RunList, SessionId, TaskId } from "../domain/factory.ts";
import { Prompt } from "../domain/instructions.ts";
import { Instant } from "../domain/instant.ts";
import { Text, type Malformed } from "../domain/json.ts";
import { Permission, type NodeOptions, type Settings, type ToolList, type Workspace } from "../domain/permission.ts";
import { Result } from "../domain/result.ts";
import {
  Fleet,
  Slot,
  type AgentProcess,
  type Command,
  type FleetDecision,
  type FleetSnapshot,
  type KeepTree,
  type Observation,
  type Outcome,
  type SlotEvent,
} from "../domain/supervisor.ts";

export type Trouble = Readonly<{ cause: "unreachable" | "refused" | "broken" | "login-required"; detail: string }>;
type Attempt<T> = Promise<Result<T, Trouble>>;

export type Maat = Readonly<{
  claim: (session: SessionId) => Attempt<Holding | undefined>;
  runs: () => Attempt<RunList>;
  extend: (task: TaskId, occupancy: OccupancyId) => Attempt<Run>;
  record: (task: TaskId, occupancy: OccupancyId, outcome: Outcome) => Attempt<Run>;
}>;

export type Git = Readonly<{
  prepare: (slot: SlotId, repository: Repository, branch: FactoryBranch, role: AssignmentKind) => Attempt<void>;
  review: (slot: SlotId, head: CommitSha) => Attempt<void>;
  changes: (slot: SlotId) => Attempt<readonly Change[]>;
  push: (slot: SlotId, push: Push, title: PullTitle) => Attempt<void>;
}>;

export type GitHub = Readonly<{
  open: (repository: Repository, branch: FactoryBranch) => Attempt<PullRequestUrl | undefined>;
  create: (repository: Repository, branch: FactoryBranch, text: PullRequestText) => Attempt<Text>;
  view: (repository: Repository, pull: PullRequestUrl | PullNumber) => Attempt<PullRequest>;
  merge: (merge: Merge) => Attempt<void>;
}>;

export type Launch = Readonly<{
  slot: SlotId;
  occupancy: OccupancyId;
  model: AgentModel;
  tools: ToolList;
  schema: ReportSchema;
  settings: Settings;
  nodeOptions: NodeOptions;
  prompt: Prompt;
}>;

export type Claude = Readonly<{
  find: (slot: SlotId, occupancy: OccupancyId) => Promise<AgentProcess | undefined>;
  start: (launch: Launch) => Attempt<AgentProcess>;
  observe: (slot: SlotId, agent: AgentProcess) => Promise<Observation>;
  stop: (agent: AgentProcess) => Promise<void>;
  sweep: (slot: SlotId) => Promise<void>;
}>;

export type Workspaces = Readonly<{
  at: (slot: SlotId) => Result<Workspace, Malformed>;
  fresh: (slot: SlotId) => Promise<void>;
  close: (slot: SlotId, keep: KeepTree) => Promise<void>;
}>;

export type Journal = Readonly<{
  load: () => string | undefined;
  save: (snapshot: FleetSnapshot) => void;
}>;

export type Server = Readonly<{ ensure: () => Promise<void>; stop: () => Promise<void> }>;

export type Ports = Readonly<{
  maat: Maat;
  git: Git;
  github: GitHub;
  claude: Claude;
  workspaces: Workspaces;
  journal: Journal;
  server: Server;
  now: () => Instant;
  newSession: () => SessionId;
  wait: () => Promise<unknown>;
  log: (message: string) => void;
}>;

// 停止の途中で失敗した操作と子の終了は、再起動後にやり直すので状態に反映しない
const DROPPED_ON_SHUTDOWN = new Set<SlotEvent["kind"]>(["unreachable", "broken", "agent-observed"]);

export function createSupervisor(config: FactoryConfig, ports: Ports, signal: AbortSignal) {
  let fleet = Fleet.start(config);
  let lastTrouble = "";
  let signIn = "";
  const retries = new Map<SlotId, readonly Command[]>();
  const busy = new Map<SlotId, Promise<void>>();

  const find = (id: SlotId) => fleet.slots.find((found) => Slot.id(found) === id);

  function settle(next: Fleet) {
    const before = fleet.access.kind;
    fleet = next;
    ports.journal.save(Fleet.snapshot(fleet));
    if (before === fleet.access.kind) return;
    ports.log(
      fleet.access.kind === "required"
        ? `認証できないので、実行中の作業を保持して新しいタスクを受け取らずに待ちます: ${signIn}`
        : "認証を確認できたので再開します",
    );
  }

  function apply(decision: FleetDecision) {
    settle(decision.next);
    return decision.commands;
  }

  function step(id: SlotId, event: SlotEvent) {
    const before = find(id)?.kind;
    const commands = apply(Fleet.step(fleet, id, event, ports.now()));
    const after = find(id)?.kind;
    if (before !== after) ports.log(`slot ${id}: ${before} -> ${after ?? "released"}`);
    return commands;
  }

  function awaitSignIn(detail: string) {
    if (fleet.access.kind === "required" && detail !== signIn) ports.log(`認証を待っています: ${detail}`);
    signIn = detail;
  }

  function troubled(command: Command["kind"], trouble: Trouble): SlotEvent {
    if (trouble.cause === "login-required") {
      awaitSignIn(trouble.detail);
      return { kind: "login-required" };
    }
    ports.log(`${command}: ${trouble.detail}`);
    if (trouble.cause === "refused") return { kind: "record-refused" };
    if (trouble.cause === "broken") return { kind: "broken", reason: Reason.of(trouble.detail) };
    return { kind: "unreachable", command };
  }

  async function start(command: Extract<Command, { kind: "start-agent" }>, role: AgentRole): Promise<SlotEvent> {
    const { slot, base } = command;
    const found = await ports.claude.find(slot, base.occupancy);
    if (found !== undefined) return { kind: "agent-started", agent: found };
    if (role === "reviewer" && base.head !== undefined) {
      const reviewed = await ports.git.review(slot, base.head);
      if (!reviewed.ok) return troubled(command.kind, reviewed.error);
    }
    const workspace = ports.workspaces.at(slot);
    if (!workspace.ok) return troubled(command.kind, { cause: "broken", detail: "作業場所のパスを使えません" });
    const started = await ports.claude.start({
      slot,
      occupancy: base.occupancy,
      model: FactoryConfig.agent(config, role),
      tools: Permission.tools(role),
      schema: ReportSchema.of(role),
      settings: Permission.settings(role, workspace.value, config.checks),
      nodeOptions: Permission.nodeOptions(role, workspace.value),
      prompt: Prompt.of(role, base.holding, base.head, config.checks),
    });
    return started.ok ? { kind: "agent-started", agent: started.value } : troubled(command.kind, started.error);
  }

  async function publish(command: Extract<Command, { kind: "publish" }>): Promise<SlotEvent> {
    const { slot, base, push, text } = command;
    const pushed = await ports.git.push(slot, push, text.title);
    if (!pushed.ok) return troubled(command.kind, pushed.error);
    const open = await ports.github.open(base.repository, base.branch);
    if (!open.ok) return troubled(command.kind, open.error);
    if (open.value !== undefined) {
      const url = Text.parse(open.value);
      if (url.ok) return { kind: "published", pullRequest: url.value };
    }
    const created = await ports.github.create(base.repository, base.branch, text);
    return created.ok ? { kind: "published", pullRequest: created.value } : troubled(command.kind, created.error);
  }

  async function merge(command: Extract<Command, { kind: "merge" }>): Promise<SlotEvent | undefined> {
    const merged = await ports.github.merge(command.merge);
    if (merged.ok) return { kind: "merged" };
    ports.log(`merge: ${merged.error.detail}`);
    const current = find(command.slot);
    if (current?.kind !== "merging") return undefined;
    const pull = await ports.github.view(current.base.repository, command.merge.number);
    return pull.ok
      ? { kind: "merge-rejected", pull: pull.value, reason: Reason.of(merged.error.detail) }
      : troubled(command.kind, pull.error);
  }

  async function extend(command: Extract<Command, { kind: "extend" | "confirm-lease" }>): Promise<SlotEvent> {
    const extended = await ports.maat.extend(command.task, command.occupancy);
    if (!extended.ok) {
      if (extended.error.cause !== "refused") return troubled(command.kind, extended.error);
      const runs = await ports.maat.runs();
      const run = runs.ok ? runs.value.runs.find((found) => String(found.task) === command.task) : undefined;
      return { kind: "lease-refused", state: run?.state };
    }
    const expiresAt = Instant.parse(extended.value.occupancy?.expires_at);
    return expiresAt.ok
      ? { kind: "lease-extended", expiresAt: expiresAt.value }
      : { kind: "lease-refused", state: extended.value.state };
  }

  async function perform(command: Command): Promise<SlotEvent | undefined> {
    switch (command.kind) {
      case "claim": {
        const claimed = await ports.maat.claim(command.session);
        if (!claimed.ok) return troubled(command.kind, claimed.error);
        return claimed.value === undefined ? { kind: "nothing-to-claim" } : { kind: "claimed", holding: claimed.value };
      }
      case "prepare": {
        const { slot, base } = command;
        await ports.workspaces.fresh(slot);
        const prepared = await ports.git.prepare(slot, base.repository, base.branch, base.role);
        return prepared.ok ? { kind: "prepared" } : troubled(command.kind, prepared.error);
      }
      case "start-agent":
        return start(command, command.role);
      case "observe-agent": {
        const observation = await ports.claude.observe(command.slot, command.agent);
        return { kind: "agent-observed", observation };
      }
      case "stop-agent":
        await ports.claude.stop(command.agent);
        return undefined;
      case "extend":
      case "confirm-lease":
        return extend(command);
      case "inspect-changes": {
        const changes = await ports.git.changes(command.slot);
        return changes.ok ? { kind: "changes-inspected", changes: changes.value } : troubled(command.kind, changes.error);
      }
      case "publish":
        return publish(command);
      case "observe-pull-request": {
        const current = find(command.slot);
        if (current === undefined || !("base" in current)) return undefined;
        const pull = await ports.github.view(current.base.repository, command.pullRequest);
        return pull.ok ? { kind: "pull-request-observed", pull: pull.value } : troubled(command.kind, pull.error);
      }
      case "merge":
        return merge(command);
      case "record": {
        const recorded = await ports.maat.record(command.task, command.occupancy, command.outcome);
        return recorded.ok ? { kind: "recorded", state: recorded.value.state } : troubled(command.kind, recorded.error);
      }
      case "close":
        await ports.claude.sweep(command.slot);
        await ports.workspaces.close(command.slot, command.keep);
        return { kind: "closed" };
      case "pause":
        return undefined;
    }
  }

  async function attempt(command: Command) {
    try {
      return await perform(command);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown";
      const preparing = command.kind === "prepare" || command.kind === "start-agent";
      return troubled(command.kind, { cause: preparing ? "broken" : "unreachable", detail });
    }
  }

  async function drain(id: SlotId, commands: readonly Command[]) {
    let queue = commands;
    for (;;) {
      const [command, ...rest] = queue;
      if (command === undefined || (signal.aborted && command.kind !== "stop-agent")) return;
      queue = rest;
      const event = await attempt(command);
      if (event === undefined || (signal.aborted && DROPPED_ON_SHUTDOWN.has(event.kind))) continue;
      // 続けて送る記録は、最後の応答だけで状態を決める
      if (event.kind === "recorded" && command.kind === "record" && rest[0]?.kind === "record") continue;
      const decided = step(id, event);
      if (event.kind === "login-required") {
        if (command.kind !== "confirm-lease" && rest.length > 0) retries.set(id, rest);
        return;
      }
      if (event.kind === "unreachable") {
        if (decided.length > 0) retries.set(id, decided);
        // 延長を確認できなければ、後に続く push と merge を実行しない
        if (decided.length > 0 || command.kind === "confirm-lease") return;
      } else if (decided.length > 0) {
        retries.delete(id);
        queue = decided;
      }
    }
  }

  function launch(id: SlotId, work: () => Promise<void>) {
    const running = work()
      .catch((error: unknown) => ports.log(`slot ${id}: ${error instanceof Error ? error.message : "unknown"}`))
      .finally(() => busy.delete(id));
    busy.set(id, running);
  }

  function turn(id: SlotId, runs: RunList | undefined) {
    const retried = retries.get(id) ?? [];
    retries.delete(id);
    const before = find(id)?.kind;
    const ticked = step(id, { kind: "tick" });
    const current = find(id);
    const moved = current?.kind !== before;
    const doubted = moved || runs === undefined ? [] : step(id, { kind: "runs-observed", runs });
    const fresh = [...doubted, ...ticked.filter((command) => !doubted.some((found) => found.kind === command.kind))];
    const held = !moved && current !== undefined && Slot.unverified(current);
    if (held && retried.length > 0) retries.set(id, retried);
    const waiting = held ? [] : retried.filter((command) => !fresh.some((found) => found.kind === command.kind));
    const commands = moved ? ticked : [...fresh, ...waiting];
    if (commands.length > 0) launch(id, () => drain(id, commands));
  }

  function observeRuns(runs: Result<RunList, Trouble>) {
    if (!runs.ok && runs.error.cause === "login-required") {
      awaitSignIn(runs.error.detail);
      settle(Fleet.lose(fleet, ports.now()));
      return;
    }
    const trouble = runs.ok ? "" : runs.error.detail;
    if (trouble !== "" && trouble !== lastTrouble) ports.log(`runs: ${trouble}`);
    lastTrouble = trouble;
    if (runs.ok && fleet.access.kind === "required") settle(Fleet.regain(fleet));
  }

  async function settled() {
    while (busy.size > 0) await Promise.all(busy.values());
  }

  return {
    settled,

    restore(): Result<void, Malformed> {
      const text = ports.journal.load();
      if (text === undefined) return Result.ok(undefined);
      const restored = Fleet.restore(config, text);
      if (!restored.ok) return restored;
      fleet = restored.value;
      for (const slot of fleet.slots) {
        const id = Slot.id(slot);
        launch(id, async () => {
          if (!Slot.expectsAgent(slot)) await ports.claude.sweep(id);
          const observation = slot.kind === "working" ? await ports.claude.observe(id, slot.agent) : undefined;
          await drain(id, step(id, { kind: "restarted", observation }));
        });
      }
      return Result.ok(undefined);
    },

    async cycle() {
      await ports.server.ensure();
      const runs = Fleet.asks(fleet, ports.now()) ? await ports.maat.runs() : undefined;
      if (runs !== undefined) observeRuns(runs);
      if (signal.aborted) return;
      const reminder = Fleet.remind(fleet, ports.now());
      if (reminder.due) {
        fleet = reminder.next;
        ports.log(`認証を待っています: ${signIn}`);
      }
      for (const slot of fleet.slots) {
        const id = Slot.id(slot);
        if (!busy.has(id)) turn(id, runs?.ok ? runs.value : undefined);
      }
      if (!runs?.ok) return;
      fleet = Fleet.halt(fleet, runs.value.halted);
      const decision = Fleet.admit(fleet, ports.newSession(), ports.now());
      if (decision.commands.length === 0) return;
      for (const command of apply(decision)) {
        if (command.kind === "claim") launch(command.slot, () => drain(command.slot, [command]));
      }
    },

    async shutdown() {
      await settled();
      for (const slot of fleet.slots) await drain(Slot.id(slot), step(Slot.id(slot), { kind: "shutdown-requested" }));
      await ports.server.stop();
    },
  };
}

export async function supervise(config: FactoryConfig, ports: Ports, signal: AbortSignal): Promise<void> {
  const supervisor = createSupervisor(config, ports, signal);
  const restored = supervisor.restore();
  if (!restored.ok) {
    // 終了すると launchd が起動を繰り返すので、claim せずに停止の要求を待つ
    ports.log("state.json を読み取れないので、割り当てを受け付けません。ファイルを確認してから再起動してください");
    while (!signal.aborted) {
      await ports.server.ensure();
      await ports.wait();
    }
    await ports.server.stop();
    return;
  }
  while (!signal.aborted) {
    await supervisor.cycle();
    await ports.wait();
  }
  await supervisor.shutdown();
}
