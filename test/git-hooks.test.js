/**
 * Guards for the Husky hook configuration.
 *
 * These hooks are the project's primary quality gate — the strategy documented
 * in CLAUDE.md prefers local gates over GitHub Actions minutes. A hook file that
 * exists but is empty silently disables that gate without any visible failure,
 * which is exactly how `pre-push` came to be a no-op. These tests fail loudly if
 * that happens again.
 */

const fs = require('fs');
const path = require('path');

const HUSKY_DIR = path.join(__dirname, '..', '.husky');
const PACKAGE_JSON = path.join(__dirname, '..', 'package.json');
const LINT_STAGED_CONFIG = path.join(__dirname, '..', '.lintstagedrc.json');

/**
 * Reads a hook file and strips comments and blank lines, leaving only the
 * commands the hook actually runs.
 *
 * @param {string} name - Hook filename, e.g. 'pre-commit'.
 * @returns {string[]} Executable command lines.
 */
function hookCommands(name) {
  const contents = fs.readFileSync(path.join(HUSKY_DIR, name), 'utf8');
  return contents
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'));
}

describe('Husky hooks', () => {
  describe.each(['pre-commit', 'commit-msg', 'pre-push'])('%s', hook => {
    it('exists', () => {
      expect(fs.existsSync(path.join(HUSKY_DIR, hook))).toBe(true);
    });

    it('contains at least one command', () => {
      expect(hookCommands(hook).length).toBeGreaterThan(0);
    });
  });

  it('runs lint-staged and the test suite before each commit', () => {
    const commands = hookCommands('pre-commit').join('\n');
    expect(commands).toMatch(/lint-staged/);
    expect(commands).toMatch(/npm test/);
  });

  it('scans staged changes for secrets before each commit', () => {
    const commands = hookCommands('pre-commit').join('\n');
    expect(commands).toMatch(/gitleaks protect --staged/);
  });

  it('warns rather than silently skipping when gitleaks is absent', () => {
    const commands = hookCommands('pre-commit').join('\n');
    expect(commands).toMatch(/command -v gitleaks/);
    expect(commands).toMatch(/WARNING: gitleaks is not installed/);
  });

  it('runs the full check suite and tests before each push', () => {
    const commands = hookCommands('pre-push').join('\n');
    expect(commands).toMatch(/npm run check:all/);

    // check:all must keep the test suite inside the push gate
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.scripts['check:all']).toMatch(/npm run check/);
    expect(pkg.scripts['check:all']).toMatch(/npm test/);
  });

  // The fleet secret gate must run first, so no earlier `exit` can skip it,
  // and it must receive the refs git hands the hook on stdin.
  it('runs the fleet secret gate before the check suite', () => {
    const commands = hookCommands('pre-push').join('\n');
    const gate = commands.indexOf('push_refs | "$FLEET_SECRET_GATE" "$@" || exit 1');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(commands.indexOf('npm run check:all'));
  });

  // knip only earns its keep if the push gate runs it. Added by hand and left
  // out of check:all, it becomes another configured-but-unexecuted check of the
  // kind #127 was filed about. See https://github.com/AFixt/cookie-banner/issues/126.
  it('runs knip inside the push gate', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.scripts.knip).toBeDefined();
    expect(pkg.scripts['check:all']).toMatch(/npm run knip/);
  });

  // The accessibility checks only earn their keep if the push gate runs them —
  // the same reasoning as knip above, and the same pattern #127 was filed
  // about. This repo is a WCAG-conformant consent banner: test/accessibility.test.js
  // and test/accessibility-e2e.test.js existed and were good, and `test:a11y`
  // (the Playwright run over the rendered banner) sat outside check:all, so it
  // executed only when someone remembered the command. `npm test` does not
  // cover it: that is the unit runner, and these are Playwright specs with
  // their own config.
  it('runs the accessibility suite inside the push gate', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.scripts['test:a11y']).toBeDefined();
    expect(pkg.scripts['check:all']).toMatch(/npm run test:a11y/);
  });

  // test:a11y scans the built banner in dist/, which is gitignored, and the
  // built-output guards in the unit suite skip when dist/ is absent. So the
  // build must come before both, as it does in ci.yml; without it every a11y
  // case times out on a clean checkout.
  it('builds the bundle before the tests that read dist/', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const steps = pkg.scripts['check:all'].split('&&').map(step => step.trim());
    const build = steps.indexOf('npm run build');
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(steps.indexOf('npm test'));
    expect(build).toBeLessThan(steps.indexOf('npm run test:a11y'));
  });

  // The UCDL cases are the other half: validate:usecases checks that the
  // .uc.yaml cases in docs/usecases are well-formed, so a case broken by an
  // edit is caught at push rather than the next time someone runs the runner.
  it('validates the UCDL use cases inside the push gate', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.scripts['validate:usecases']).toBeDefined();
    expect(pkg.scripts['check:all']).toMatch(/npm run validate:usecases/);
  });

  it('keeps a knip configuration for the gate to read', () => {
    const configPath = path.join(__dirname, '..', 'knip.json');
    expect(fs.existsSync(configPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(Array.isArray(config.entry)).toBe(true);
    expect(config.entry).toContain('index.js');
  });

  // `check:all` never builds, so whether knip sees dist/ depends on whether the
  // developer happens to have built recently — and `package.json` points
  // `types` at dist/types/index.d.ts, which makes it an entry point knip reads.
  // Without this ignore the same commit passes the push gate on a clean
  // checkout and fails it on a built tree. See #132 for the finding it hid.
  it("keeps built output out of knip's view", () => {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'knip.json'), 'utf8'));
    expect(config.ignore).toEqual(expect.arrayContaining(['dist/**']));
  });

  // A knip rule demoted to `warn` or `off` reports on every run and fails
  // nothing — documentation, not enforcement, which is the pattern #127 was
  // filed about. `exports` sat at `warn` with nine findings until #136 resolved
  // them; this keeps the next demotion from going in unnoticed. Fix the
  // finding, or add a narrow per-file ignore with a reason, instead.
  it('does not demote any knip rule below error', () => {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'knip.json'), 'utf8'));
    const demoted = Object.entries(config.rules || {}).filter(([, level]) => level !== 'error');
    expect(demoted).toEqual([]);
  });

  it('validates commit messages against commitlint', () => {
    expect(hookCommands('commit-msg').join('\n')).toMatch(/commitlint/);
  });
});

describe('lint-staged configuration', () => {
  let config;

  beforeAll(() => {
    config = JSON.parse(fs.readFileSync(LINT_STAGED_CONFIG, 'utf8'));
  });

  it('lints and formats JavaScript', () => {
    expect(config['*.js']).toEqual(expect.arrayContaining(['eslint --fix', 'prettier --write']));
  });

  it('lints and formats CSS', () => {
    expect(config['*.css']).toEqual(
      expect.arrayContaining(['stylelint --fix', 'prettier --write'])
    );
  });

  it('formats documentation and config files', () => {
    expect(config['*.{md,json,yml,yaml}']).toEqual(expect.arrayContaining(['prettier --write']));
  });
});

describe('check script', () => {
  let scripts;

  beforeAll(() => {
    scripts = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')).scripts;
  });

  it('is defined so the pre-push hook has something to run', () => {
    expect(scripts.check).toBeDefined();
  });

  it.each(['lint', 'format:check', 'lint:css', 'lint:md'])('includes the %s gate', gate => {
    expect(scripts.check).toContain(gate);
    expect(scripts[gate]).toBeDefined();
  });
});
