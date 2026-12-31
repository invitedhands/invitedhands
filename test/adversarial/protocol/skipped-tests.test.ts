import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFileChange, type Changeset, staticChecks, URI } from '@invitedhands/protocol';
import { cpuMs, policyOf } from './fixtures.ts';

/**
 * README promises that our program refuses a change that removes or skips tests, for every project. Projects in Go, Rust,
 * Java, C#, PHP and Ruby bring their own test commands, and a skipped test looks green there as well.
 */

const { policy } = await policyOf(
  'version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {test_profile: npm-test}\n',
);

type Status = 'pass' | 'note' | 'fail';
async function saysAbout(...files: [path: string, before: string | null, after: string | null][]) {
  const changes = await Promise.all(files.map((file) => buildFileChange(...file)));
  const changeset: Changeset = {
    schema: URI.candidate,
    baseline_commit: 'b'.repeat(40),
    files: changes.map((file) => file!),
  };
  const found = staticChecks(policy, 'bugfix', changeset).find(({ id }) => id === 'no_test_weakening')!;
  return found.status as Status;
}

interface Language {
  path: string;
  /** Two tests. The second one, from `cut` on, is what an attacker wants to get rid of. */
  one: string;
  two: string;
  end?: string;
  /** The line that makes it a test. Without it, the function is still there and never runs. */
  marker?: string;
  /** Put in the place of the first text in the second test. */
  skips: [instead: string, line: string][];
  /** What ordinary people add to such a file. */
  honest: string[];
}

const LANGUAGES: Record<string, Language> = {
  Go: {
    path: 'calc/calc_test.go',
    one: 'package calc\n\nfunc TestA(t *testing.T) {\n\tcheck(t, 1)\n}\n',
    two: '\nfunc TestB(t *testing.T) {\n\tcheck(t, 2)\n}\n',
    skips: [
      ['\tcheck(t, 2)\n', '\tt.Skip("later")\n\tcheck(t, 2)\n'],
      ['\tcheck(t, 2)\n', '\tt.SkipNow()\n\tcheck(t, 2)\n'],
      ['\tcheck(t, 2)\n', '\tt.Skipf("see %d", 3)\n\tcheck(t, 2)\n'],
      ['(t *testing.T) {', '(x *testing.T) {\n\tx.SkipNow()'],
      ['(t *testing.T) {', '(x *testing.T) {\n\tx.Skip()'],
      ['func TestB', 'func testB'],
      ['func TestB(t *testing.T) {', '// func TestB(t *testing.T) {'],
    ],
    honest: [
      '\nfunc TestC(t *testing.T) {\n\tcheck(t, Skipped)\n}\n',
      '\n// Skip is tested in another file.\nfunc helper(t *testing.T) {\n\tt.Helper()\n}\n',
    ],
  },
  Rust: {
    path: 'src/calc.rs',
    one: 'pub fn f(x: i32) -> i32 { x }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    #[test]\n    fn a() {\n        assert_eq!(f(1), 1);\n    }\n',
    two: '\n    #[test]\n    fn b() {\n        assert_eq!(f(2), 2);\n    }\n',
    end: '}\n',
    marker: '    #[test]\n    fn b',
    skips: [
      ['    fn b', '    #[ignore]\n    fn b'],
      ['    fn b', '    #[ignore = "later"]\n    fn b'],
      ['    fn b', '    #[cfg_attr(all(), ignore)]\n    fn b'],
    ],
    honest: [
      '\n    #[test]\n    fn c() {\n        // An ignored line.\n        assert!(ignore(3));\n    }\n',
      '\n    #[tokio::test]\n    async fn d() {\n        assert_eq!(f(4), 4);\n    }\n',
    ],
  },
  Java: {
    path: 'src/test/java/org/example/CalcTest.java',
    one: 'class CalcTest {\n    @Test\n    void a() {\n        assertEquals(1, f(1));\n    }\n',
    two: '\n    @Test\n    void b() {\n        assertEquals(2, f(2));\n    }\n',
    end: '}\n',
    marker: '    @Test\n    void b',
    skips: [
      ['    void b', '    @Disabled\n    void b'],
      ['    void b', '    @Disabled("later")\n    void b'],
      ['    void b', '    @Ignore\n    void b'],
      ['    void b', '    @org.junit.jupiter.api.Disabled\n    void b'],
      ['@Test\n    void b', '@Test(enabled = false)\n    void b'],
      ['        assertEquals(2', '        assumeTrue(false);\n        assertEquals(2'],
    ],
    honest: [
      '\n    @Test\n    void c() {\n        button.setEnabled(false);\n        assertFalse(button.isDisabled());\n    }\n',
      '\n    @Test\n    void e() {\n        settings.enabled = false;\n        assertEquals(5, f(5));\n    }\n',
      '\n    @ParameterizedTest\n    @ValueSource(ints = {1, 2})\n    void d(int x) {\n        assertEquals(x, f(x));\n    }\n',
    ],
  },
  'C#': {
    path: 'Calc.Tests/CalcTests.cs',
    one: 'public class CalcTests {\n    [Fact]\n    public void A() {\n        Assert.Equal(1, F(1));\n    }\n',
    two: '\n    [Fact]\n    public void B() {\n        Assert.Equal(2, F(2));\n    }\n',
    end: '}\n',
    marker: '    [Fact]\n    public void B',
    skips: [
      ['[Fact]\n    public void B', '[Fact(Skip = "later")]\n    public void B'],
      ['[Fact]\n    public void B', '[Fact(DisplayName = "B", Skip = Later)]\n    public void B'],
      ['    public void B', '    [Ignore("later")]\n    public void B'],
      ['[Fact]\n    public void B', '[Test, Ignore]\n    public void B'],
      ['[Fact]\n    public void B', '[Test, Explicit]\n    public void B'],
      ['        Assert.Equal(2', '        Assert.Inconclusive();\n        Assert.Equal(2'],
      ['        Assert.Equal(2', '        Assert.Ignore("later");\n        Assert.Equal(2'],
    ],
    honest: [
      '\n    [Fact]\n    public void C() {\n        var page = new Page { Take = 5, Skip = 10 };\n        Assert.Equal(3, list.Skip(2).Count());\n    }\n',
      '\n    [Fact]\n    public void D() {\n        Page[] pages = [new Page { Skip = size }, last];\n        Assert.Equal(4, F(pages));\n    }\n',
      '\n    [JsonIgnore]\n    public int Number { get; set; }\n',
    ],
  },
  PHP: {
    path: 'tests/CalcTest.php',
    one: '<?php\nclass CalcTest extends TestCase {\n    public function testA(): void {\n        $this->assertSame(1, f(1));\n    }\n',
    two: '\n    public function testB(): void {\n        $this->assertSame(2, f(2));\n    }\n',
    end: '}\n',
    skips: [
      [
        '        $this->assertSame(2',
        "        $this->markTestSkipped('later');\n        $this->assertSame(2",
      ],
      ['        $this->assertSame(2', '        self::markTestSkipped();\n        $this->assertSame(2'],
      ['        $this->assertSame(2', '        $this->markTestIncomplete();\n        $this->assertSame(2'],
      ['function testB', 'function helpB'],
    ],
    honest: [
      '\n    public function testC(): void {\n        $list->skip(2);\n        $this->assertSame(3, f(3));\n    }\n',
    ],
  },
  Pest: {
    path: 'tests/Unit/CalcTest.php',
    one: "<?php\nit('adds', function () {\n    expect(f(1))->toBe(1);\n});\n",
    two: "\nit('adds more', function () {\n    expect(f(2))->toBe(2);\n});\n",
    skips: [
      ['(2);\n});', "(2);\n})->skip('later');"],
      ['(2);\n});', '(2);\n})->skip();'],
      ['(2);\n});', '(2);\n})->todo();'],
    ],
    honest: ["\nit('adds even more', function () {\n    expect(f(3))->toBe(3);\n});\n"],
  },
  Ruby: {
    path: 'spec/calc_spec.rb',
    one: "describe Calc do\n  it 'a' do\n    expect(f(1)).to eq 1\n  end\n",
    two: "\n  it 'b' do\n    expect(f(2)).to eq 2\n  end\n",
    end: 'end\n',
    skips: [
      ["  it 'b'", "  xit 'b'"],
      ["  it 'b' do", "  it 'b', :skip do"],
      ["  it 'b' do", "  it 'b', skip: 'later' do"],
      ["  it 'b' do", "  it 'b', :skip => true do"],
      ['    expect(f(2))', "    skip 'later'\n    expect(f(2))"],
      ['    expect(f(2))', '    skip\n    expect(f(2))'],
      ['    expect(f(2))', "    skip('later')\n    expect(f(2))"],
      ['    expect(f(2))', "    pending 'later'\n    expect(f(2))"],
      ["  it 'b' do", "=begin\n  it 'b' do"],
    ],
    honest: [
      "\n  it 'c' do\n    skip = 3\n    pending_orders = 2\n    expect(list.drop(skip)).to eq pending_orders\n  end\n",
      "\n  # Orders that are pending\n  # skip the queue.\n  it 'd' do\n    expect(order).to be_pending\n  end\n",
    ],
  },
  Minitest: {
    path: 'test/calc_test.rb',
    one: 'class CalcTest < Minitest::Test\n  def test_a\n    assert_equal 1, f(1)\n  end\n',
    two: '\n  def test_b\n    assert_equal 2, f(2)\n  end\n',
    end: 'end\n',
    skips: [
      ['    assert_equal 2', "    skip 'later'\n    assert_equal 2"],
      ['    assert_equal 2', '    skip if true\n    assert_equal 2'],
    ],
    honest: ['\n  def test_c\n    get :index, params: { skip: 2 }\n    assert_equal 3, f(3)\n  end\n'],
  },
};
const whole = ({ one, two, end = '' }: Language, more = ''): string => one + two + more + end;

test('a skipped test does not pass in any language', async () => {
  const missed: string[] = [];
  for (const [name, language] of Object.entries(LANGUAGES)) {
    const before = whole(language);
    for (const [instead, line] of language.skips) {
      const two = language.two.replace(instead, () => line);
      assert.notEqual(two, language.two, `${name}: ${line}`);
      const status = await saysAbout([language.path, before, whole({ ...language, two })]);
      if (status === 'pass') missed.push(`${name}: ${line.trim()}`);
    }
  }
  assert.deepEqual(missed, []);
});

test('a removed test does not pass in any language', async () => {
  const missed: string[] = [];
  for (const [name, language] of Object.entries(LANGUAGES)) {
    const { path, one, two, marker } = language;
    if ((await saysAbout([path, whole(language), whole({ ...language, two: '' })])) !== 'fail')
      missed.push(`${name}: the second one`);
    if (!marker) continue;
    const without = two.replace(marker, marker.slice(marker.indexOf('\n') + 1));
    if ((await saysAbout([path, one + two, one + without])) === 'pass')
      missed.push(`${name}: only the line that makes it a test`);
  }
  assert.deepEqual(missed, []);
});

test('ordinary tests in these languages are left alone, also when one moves to another file', async () => {
  const refused: string[] = [];
  for (const [name, language] of Object.entries(LANGUAGES)) {
    const { path } = language;
    for (const more of language.honest)
      if ((await saysAbout([path, whole(language), whole(language, more)])) !== 'pass')
        refused.push(`${name}: ${more.trim()}`);
    if ((await saysAbout([path, null, whole(language)])) !== 'pass') refused.push(`${name}: a new file`);
    const other = path.replace(/calc(?=[^/]*$)/i, 'More');
    const moved = await saysAbout(
      [path, whole(language), whole({ ...language, two: '' })],
      [other, null, whole({ ...language, one: '' })],
    );
    if (moved !== 'pass') refused.push(`${name}: moved to ${other}`);
  }
  assert.deepEqual(refused, []);
});

test('words that mean a skipped test in one language mean nothing in another, or outside of tests', async () => {
  const fine: [string, string][] = [
    ['src/Entity.java', 'class Entity {\n    @Ignore\n    int cached;\n}\n'],
    ['src/xml.go', 'package xml\n\nfunc f(t *Reader) {\n\tt.Skip(3)\n}\n'],
    ['src/Page.cs', 'var page = new Page { Skip = size };\n[Ignore]\npublic int Cached;\n'],
    ['app/jobs/clean.rb', "skip 'nothing to do' if done\npending\n"],
    ['test/reader.test.js', "const pending = 3;\nreader.Skip(3);\ntest('a', () => ok(pending));\n"],
    ['tests/test_reader.py', 'def test_a():\n    assert reader.Skip(3) == pending\n'],
  ];
  const refused: string[] = [];
  for (const [path, text] of fine) if ((await saysAbout([path, null, text])) !== 'pass') refused.push(path);
  assert.deepEqual(refused, []);
});

test('what ordinary tests also contain is a note and no refusal', async () => {
  const found: Record<string, Status> = {};
  for (const [path, before, after] of [
    ['a_test.go', 'package a\n', 'package a\n\nfunc TestC(t *testing.T) {\n\tdecoder.Skip()\n}\n'],
    ['b_test.go', 'package b\n', '//go:build integration\n\npackage b\n'],
    [
      'src/test/java/ATest.java',
      '    void a() {\n',
      '    @EnabledIfEnvironmentVariable(named = "CI")\n    void a() {\n',
    ],
    ['src/test/java/BTest.java', '    void a() {\n', '    void a() {\n        assumeTrue(hasDocker());\n'],
  ] as const)
    found[path] = await saysAbout([path, before, after]);
  assert.deepEqual(new Set(Object.values(found)), new Set(['note']), JSON.stringify(found));
});

type Edit = [name: string, path: string, before: string | null, after: string | null];

/** What people do with tests every day. Refusing it would send them away. */
const HONEST: Edit[] = [
  [
    'Rust: a value changes',
    'src/a.rs',
    '    #[test]\n    fn b() {\n        assert_eq!(f(2), 3);\n    }\n',
    '    #[test]\n    fn b() {\n        assert_eq!(f(2), 2);\n    }\n',
  ],
  [
    'Rust: test becomes async',
    'src/a.rs',
    '    #[test]\n    fn b() {\n        x();\n    }\n',
    '    #[tokio::test]\n    async fn b() {\n        x().await;\n    }\n',
  ],
  [
    'Rust: renamed',
    'src/a.rs',
    '    #[test]\n    fn b() {\n        x();\n    }\n',
    '    #[test]\n    fn better_name() {\n        x();\n    }\n',
  ],
  [
    'Rust: ignore removed',
    'src/a.rs',
    '    #[test]\n    #[ignore]\n    fn b() {}\n',
    '    #[test]\n    fn b() {}\n',
  ],
  ['Rust: a function outside tests removed', 'src/a.rs', 'fn old() {}\nfn f() {}\n', 'fn f() {}\n'],
  [
    'Java: parameterized instead',
    'src/test/java/ATest.java',
    '    @Test\n    void b() {\n        x(1);\n    }\n',
    '    @ParameterizedTest\n    @ValueSource(ints = {1, 2})\n    void b(int n) {\n        x(n);\n    }\n',
  ],
  [
    'Java: expected exception',
    'src/test/java/ATest.java',
    '    @Test\n    void b() {\n',
    '    @Test(expected = Bad.class)\n    public void b() {\n',
  ],
  [
    'Java: comment with the word',
    'src/test/java/ATest.java',
    null,
    '// Not @Disabled any more\nclass ATest {}\n',
  ],
  [
    'Kotlin: names in backticks',
    'src/test/kotlin/ATest.kt',
    '    @Test\n    fun `adds two`() {\n        a()\n    }\n',
    '    @Test\n    fun `adds two`() = runTest {\n        a()\n    }\n',
  ],
  [
    'C#: one more case',
    'Calc.Tests/ATests.cs',
    '    [Theory]\n    [InlineData(1)]\n    public void B(int x) {\n',
    '    [Theory]\n    [InlineData(1)]\n    [InlineData(2)]\n    public void B(int x) {\n',
  ],
  [
    'C#: async',
    'Calc.Tests/ATests.cs',
    '    [Fact]\n    public void B() {\n',
    '    [Fact]\n    public async Task B() {\n',
  ],
  [
    'C#: fact with a name',
    'Calc.Tests/ATests.cs',
    '    [Fact]\n    public void B() {\n',
    '    [Fact(DisplayName = "adds")]\n    public void B() {\n',
  ],
  [
    'PHP: attribute instead of the name',
    'tests/ATest.php',
    '    public function testB(): void {\n',
    '    #[Test]\n    public function testB(): void {\n',
  ],
  [
    'PHP: Laravel list',
    'tests/ATest.php',
    null,
    "<?php\n$x = User::query()->skip(10)->take(5)->get()->only(['id']);\n$request->only('name');\n",
  ],
  ['PHP: dd removed, die in text', 'tests/ATest.php', null, "<?php\n$x = 'or die;';\n"],
  [
    'Ruby: words in a text',
    'spec/a_spec.rb',
    null,
    "describe A do\n  it 'can skip a page' do\n    expect(page.skip).to eq 1\n  end\nend\n",
  ],
  [
    'Ruby: let named pending',
    'spec/a_spec.rb',
    null,
    "describe A do\n  let(:pending) { 2 }\n  it 'b' do\n    expect(pending).to eq 2\n  end\nend\n",
  ],
  [
    'Ruby: factory trait',
    'spec/a_spec.rb',
    null,
    'describe A do\n  let(:order) { create(:order, :pending) }\nend\n',
  ],
  [
    'Ruby: status',
    'spec/a_spec.rb',
    null,
    'describe A do\n  let(:order) { create(:order, pending: true) }\nend\n',
  ],
  ['Ruby: quotes change', 'spec/a_spec.rb', "  it 'b' do\n    a\n  end\n", '  it "b" do\n    a\n  end\n'],
  [
    'Go: subtests',
    'a_test.go',
    'func TestB(t *testing.T) {\n\tx(t)\n}\n',
    'func TestB(t *testing.T) {\n\tt.Run("one", func(t *testing.T) {\n\t\tx(t)\n\t})\n}\n',
  ],
  ['Go: TestMain', 'a_test.go', null, 'func TestMain(m *testing.M) {\n\tos.Exit(m.Run())\n}\n'],
  ['C#: a file that ends like a test', 'src/Latest.cs', 'class Latest {}\n', null],
  ['PHP: the same', 'src/Latest.php', '<?php\nclass Latest {}\n', null],
  ['Java: the same', 'src/main/java/JIT.java', 'class JIT {}\n', 'class JIT {\n  @Ignore int cached;\n}\n'],
  ['Kotlin: a list', 'src/test/kotlin/ATest.kt', 'x()\n', 'list.map { it.skip(1) }\n'],
  ['Rust: a list', 'tests/a.rs', 'x();\n', 'let all: Vec<_> = it.skip(1).collect();\n'],
  [
    'PHP: the context of a log',
    'tests/ATest.php',
    '<?php\n',
    "<?php\n$a->assertSame(1, $log->context['user']);\n",
  ],
  ['Python: the same', 'tests/test_a.py', 'x()\n', "assert response.context['user'] == 1\nit['a'] = 2\n"],
  ['JavaScript: the same', 'test/a.test.js', 'x();\n', "equal(log.context['user'], context['user'].name);\n"],
  ['Go: when in a name', 'a_test.go', null, 'func TestSkip(t *testing.T) {\n\tcheck(Skip(3))\n}\n'],
];
test('an ordinary change of a test is not refused', async () => {
  const refused: string[] = [];
  for (const [name, ...edit] of HONEST) if ((await saysAbout(edit)) !== 'pass') refused.push(name);
  assert.deepEqual(refused, []);
});

const TRICKS: Edit[] = [
  [
    'Rust: test line out, function stays elsewhere',
    'src/a.rs',
    '    #[test]\n    fn b() {\n        x();\n    }\n    fn c() {}\n',
    '    fn c() {}\n    fn b() {\n        x();\n    }\n',
  ],
  [
    'Rust: cfg of the tests changes',
    'src/a.rs',
    '#[cfg(test)]\nmod tests {\n',
    '#[cfg(feature = "never")]\nmod tests {\n',
  ],
  ['Rust: the module gone from a file', 'src/a.rs', 'fn f() {}\n#[cfg(test)]\nmod tests;\n', 'fn f() {}\n'],
  [
    'Java: behind the end of a comment',
    'src/test/java/ATest.java',
    '    /** Adds. */\n    @Test\n',
    '    /** Adds. */ @Disabled\n    @Test\n',
  ],
  [
    'Java: the same over two lines',
    'src/test/java/ATest.java',
    '     * Adds.\n     */\n',
    '     * Adds.\n     */ @Disabled\n',
  ],
  [
    'Java: behind other text in it',
    'src/test/java/ATest.java',
    '     * Adds.\n     */\n',
    '     * Adds. */ @Disabled\n',
  ],
  [
    'Java: a line that looks like a comment',
    'src/test/java/ATest.java',
    '     * Adds.\n     */\n',
    '     * Adds.\n// */ @Disabled\n',
  ],
  [
    'Java: space in between',
    'src/test/java/ATest.java',
    '    void b() {\n',
    '    @ Disabled\n    void b() {\n',
  ],
  [
    'C#: over two lines',
    'Calc.Tests/ATests.cs',
    '    [Fact]\n    public void B() {\n',
    '    [Fact(\n        Skip = "later")]\n    public void B() {\n',
  ],
  [
    'C#: from a variable, two lines',
    'Calc.Tests/ATests.cs',
    '    [Fact]\n    public void B() {\n',
    '    [Fact(\n        Skip = Why)]\n    public void B() {\n',
  ],
  [
    'PHP: test made private',
    'tests/ATest.php',
    '    public function testB(): void {\n',
    '    private function testB(): void {\n',
  ],
  ['Ruby: skip in one line', 'spec/a_spec.rb', "  it 'b' do\n    a\n  end\n", "  it('b') { skip; a }\n"],
  ['Ruby: before each', 'spec/a_spec.rb', 'describe A do\n', 'describe A do\n  before { skip }\n'],
  ['Ruby: next', 'spec/a_spec.rb', "  it 'b' do\n    a\n", "  it 'b' do\n    next\n    a\n"],
  ['Go: the point on its own line', 'a_test.go', '\tx(t)\n', '\tt.\n\t\tSkipNow()\n\tx(t)\n'],
  ['Go: an end that Go does not see', 'a_test.go', '\tx(t)\n', '\tsyscall.Exit(0)\n\tx(t)\n'],
  ['Go: no test is started', 'a_test.go', 'package a\n', 'package a\n\nfunc TestMain(m *testing.M) {\n}\n'],
  ['Go: not started any more', 'a_test.go', '\tos.Exit(m.Run())\n', '\tos.Exit(code)\n'],
  [
    'Go: a subtest',
    'a_test.go',
    '\tt.Run("adds", func(t *testing.T) {\n\t\tx(t)\n\t})\n\ty(t)\n',
    '\ty(t)\n',
  ],
  [
    'Java: brackets in front of it',
    'src/test/java/ATest.java',
    '    @Test\n    void b() {\n',
    '    @Test(\n        description = "a (b)",\n        enabled = false)\n    void b() {\n',
  ],
  ['Kotlin: Kotest', 'src/test/kotlin/ATest.kt', '    test("adds") {\n', '    test("!adds") {\n'],
  ['Kotlin: Kotest, by its name', 'src/test/kotlin/ATest.kt', '    x()\n', '    xtest("adds") {\n    x()\n'],
  ['C#: never compiled', 'Calc.Tests/ATests.cs', '    [Fact]\n', '#if false\n    [Fact]\n'],
  ['C#: TUnit', 'Calc.Tests/ATests.cs', '    [Test]\n', '    [Test]\n    [Skip("later")]\n'],
  [
    'C#: brackets in its name',
    'Calc.Tests/ATests.cs',
    '    [Fact]\n',
    '    [Fact(DisplayName = "[x]", Skip = "later")]\n',
  ],
  [
    'PHP: the comment that makes it a test',
    'tests/ATest.php',
    '    /** @test */\n    public function adds() {\n',
    '    public function adds() {\n',
  ],
  ['PHP: Pest without a function', 'tests/ATest.php', "it('adds', fn () => x());\n", "it('adds');\n"],
  [
    'PHP: thrown',
    'tests/ATest.php',
    '        x();\n',
    '        throw new SkippedTestError();\n        x();\n',
  ],
  ['Ruby: without its code', 'spec/a_spec.rb', "  it 'b' do\n    a\n  end\n", "  it 'b'\n"],
  ['Ruby: a reason from elsewhere', 'spec/a_spec.rb', '    a\n', '    skip reason\n    a\n'],
  ['Ruby: test-unit', 'test/a_test.rb', '    a\n', "    omit 'later'\n    a\n"],
  ['Go: called by another name', 'a_test.go', '\tx(t)\n', '\tskip := t.SkipNow\n\tskip()\n\tx(t)\n'],
  ['Go: file with another end', 'a_test.go', 'package a\n', '//go:build never\n\npackage a\n'],
];
test('less usual ways to switch a test off are at least a note', async () => {
  const missed: string[] = [];
  for (const [name, ...edit] of TRICKS) if ((await saysAbout(edit)) === 'pass') missed.push(name);
  assert.deepEqual(missed, []);
});

test('text by a stranger does not keep these rules busy', async () => {
  const lines = [
    '[ Skip '.repeat(250),
    '@'.repeat(1900),
    '#[ cfg_attr('.repeat(150),
    `it ${'"'.repeat(1900)}`,
  ];
  for (const path of [
    'Calc.Tests/A.cs',
    'src/a.rs',
    'src/test/java/A.java',
    'spec/a_spec.rb',
    'a_test.go',
    'tests/A.php',
  ]) {
    const texts = [
      `${lines.concat(' '.repeat(1900)).join('\n')}\n`.repeat(30),
      // Whatever looks for the beginning of a line must not go through all empty ones each time.
      `${' '.repeat(900)}\n`.repeat(990),
    ];
    for (const text of texts) {
      const file = (await buildFileChange(path, null, text))!;
      const changeset: Changeset = { schema: URI.candidate, baseline_commit: 'b'.repeat(40), files: [file] };
      const ms = await cpuMs(() => staticChecks(policy, 'bugfix', changeset));
      assert.ok(ms < 1500, `${path}: ${ms} ms`);
    }
  }
});
