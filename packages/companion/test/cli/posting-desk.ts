import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Policy } from '@invitedhands/protocol';
import type { Person as Asked, Question } from '../../src/flow/person.ts';
import { PersonalToken } from '../../src/maintainer/personal-token.ts';
import { PlanEditor } from '../../src/maintainer/plan-editor.ts';
import { type PostOutcome, postPlan } from '../../src/maintainer/post-plan.ts';
import { SplitStore } from '../../src/maintainer/split-store.ts';
import { type StatePaths, statePaths } from '../../src/state/paths.ts';
import { FakeIssues, TOKEN } from './fake-issues.ts';
import { tempDir } from './helpers.ts';
import { examplePlan, examplePolicy } from './plan-example.ts';

/** A maintainer who has the issues of one split created. GitHub is `FakeIssues`, and nothing is posted anywhere. */

export const REPO = { owner: 'acme', name: 'queue' };

export class Desk {
  readonly github = new FakeIssues();
  readonly paths: StatePaths;
  readonly said: string[] = [];
  readonly asked: Question[] = [];
  policy = examplePolicy();
  /** The setup on GitHub. `same`: exactly the one of this computer. */
  setup: Policy | string | null = 'same';
  answer = 'yes';
  token = PersonalToken.read(TOKEN);
  /** With the login of `gh` instead of a token. */
  by_gh: boolean;
  stop: () => void = () => undefined;

  constructor(t: TestContext, by: 'token' | 'gh' = 'token') {
    this.by_gh = by === 'gh';
    this.paths = statePaths({}, process.platform, tempDir(t));
  }

  get store(): SplitStore {
    return new SplitStore(this.paths, () => this.github.now);
  }

  readonly person: Asked = {
    howToStop: '',
    tell: (...lines) => void this.said.push(...lines),
    choose: async (question) => {
      this.asked.push(question);
      return this.answer as never;
    },
    onStop: (handler) => {
      this.stop = () => handler('you pressed Stop');
      return () => undefined;
    },
  };

  /** One run of the program. What the earlier ones left is only on the disk and on GitHub. */
  async post(change: (editor: PlanEditor) => void = () => undefined): Promise<PostOutcome> {
    const { github, policy, paths, store, setup } = this;
    if (setup === null) github.setup = null;
    else
      github.setup =
        typeof setup === 'string' && setup !== 'same'
          ? setup
          : JSON.stringify(setup === 'same' ? policy : setup);
    this.token = PersonalToken.read(TOKEN);
    const editor = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: 40, policy });
    change(editor);
    const { plan, origin, changed } = editor;
    const entry = { repository: REPO, parent: 40, origin, plan, changed, about: [], objections: [] };
    return postPlan(this.person, {
      ...{ editor, store, policy, login: this.by_gh ? github.gh : this.token, lock: paths.splitLock },
      ...{
        split: { ...entry, posting: null },
        fetch: github.fetch,
        now: () => github.now,
        sleep: github.sleep,
      },
    });
  }

  /** What has to be true at the end of every road that leads to the end. */
  complete(): void {
    const { github } = this;
    const [entry, read, module, whole, ...more] = github.created;
    assert.deepEqual(more, [], 'nothing was created twice');
    assert.deepEqual(github.issue(40).parts, [entry!.id, read!.id, module!.id, whole!.id]);
    assert.deepEqual(entry!.blocked_by, []);
    assert.deepEqual(read!.blocked_by, [entry!.id]);
    assert.deepEqual(module!.blocked_by, [entry!.id]);
    assert.deepEqual([...whole!.blocked_by].sort(), [read!.id, module!.id]);
    assert.equal(this.store.find(REPO, 40), null, 'and nothing is left to do');
  }
}

export const posted = (outcome: PostOutcome): Extract<PostOutcome, { kind: 'posted' }> => {
  assert.equal(outcome.kind, 'posted', JSON.stringify(outcome));
  return outcome as Extract<PostOutcome, { kind: 'posted' }>;
};
export const stopped = (outcome: PostOutcome): Extract<PostOutcome, { kind: 'stopped' }> => {
  assert.equal(outcome.kind, 'stopped', JSON.stringify(outcome));
  return outcome as Extract<PostOutcome, { kind: 'stopped' }>;
};
