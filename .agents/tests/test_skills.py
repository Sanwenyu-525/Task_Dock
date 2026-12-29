"""Repository instruction contracts. Run with Python 3.10+, no agent calls."""
import json
import re
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / '.agents/skills'
PROMPT = SKILLS / 'taskdock-remediation-prompt'
SCRIPT = PROMPT / 'scripts/render_prompt.py'
render = runpy.run_path(str(SCRIPT))['render']
BASE = dict(task='导出', context='用户要求导出列表', scope=['当前列表'], acceptance=['空列表也能导出表头'])


def read(path):
    return path.read_text(encoding='utf-8')


def sample():
    return json.loads(read(PROMPT / 'assets/templates/findings.template.json'))


class PromptTests(unittest.TestCase):
    def test_modes(self):
        for mode in ('bug_fix', 'feature', 'ui_polish', 'refactor', 'audit', 'audit_repair',
                     'performance', 'acceptance', 'defect_fix', 'feature_delivery'):
            with self.subTest(mode=mode):
                data = sample() if mode in ('bug_fix', 'defect_fix') else BASE
                result = render(dict(data, task_type=mode))
                self.assertIn(data['acceptance'][0], result)
                self.assertEqual('只读，不修改' in result, mode in ('audit', 'performance', 'acceptance'))
                self.assertEqual('根因' in result, mode in ('bug_fix', 'defect_fix'))

    def test_feature_without_findings(self):
        result = render(dict(BASE, task_type='feature_delivery', findings=[]))
        for term in ('根因', 'SQLite', 'IPC', 'Release', '未提供', '复现'):
            self.assertNotIn(term, result)

    def test_bad_input(self):
        for change in [dict(acceptance=[]), dict(acceptance=[' ']), dict(scope=[]),
                       dict(task_type='unknown'), dict(task_type=[]), dict(risks=['unknown']),
                       dict(findings=[]), dict(findings=[{}]), dict(findings=None)]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                render(dict(sample(), **change))

    def test_legacy(self):
        data = sample()
        del data['task_type']
        self.assertIn('NEEDS_VERIFICATION', render(data))
        self.assertIn('仅为线索', render(data))

    def test_risks(self):
        for key, term in dict(data='SQLite', native='独立桌面', ipc='IPC', release='buildId',
                              sync='断线恢复', performance='同条件').items():
            with self.subTest(key=key):
                result = render(dict(BASE, task_type='audit_repair', risks=[key, key]))
                self.assertEqual(result.count(term), 1)

    def test_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'input.json'
            for criteria, code in [([], 2), (['可导出'], 0)]:
                path.write_text(json.dumps(dict(BASE, task_type='feature', acceptance=criteria)),
                                encoding='utf-8-sig')
                proc = subprocess.run([sys.executable, '-X', 'utf8', str(SCRIPT), '--input', str(path)],
                                      capture_output=True, encoding='utf-8')
                self.assertEqual(proc.returncode, code, proc.stderr)
                self.assertIn('INVALID_FINDINGS' if code else '可导出', proc.stderr + proc.stdout)


class Instructions(unittest.TestCase):
    def test_entry(self):
        self.assertIn('均可选', read(ROOT / 'AGENTS.md'))
        self.assertIn('没有必选 Skill', read(ROOT / 'docs/AGENT_SKILL_ROUTING.md'))

    def test_skill_metadata(self):
        for path in SKILLS.glob('*/SKILL.md'):
            with self.subTest(skill=path.parent.name):
                meta = read(path).split('---', 2)[1]
                self.assertIn('name: ' + path.parent.name, meta)
                self.assertRegex(meta, r'description: \S')
                self.assertNotIn('AskUserQuestion', read(path))

    def test_links(self):
        for path in [ROOT / 'AGENTS.md', *SKILLS.rglob('*.md')]:
            for href in re.findall(r'\]\(([^)]+)\)', read(path)):
                dest = href.split('#')[0]
                if dest and '://' not in dest:
                    self.assertTrue((path.parent / dest).exists(), (path, href))

    def test_acceptance(self):
        for path in [ROOT / 'docs/INTEGRATION_BUILD.md', SKILLS / 'taskdock-acceptance/SKILL.md',
                     SKILLS / 'taskdock-acceptance/references/evidence-contract.md']:
            self.assertIn('Release 正式验收通过 / 部分通过 / 不通过 / 证据不足', read(path))
        self.assertIn('部分通过或证据不足保持原状态', read(ROOT / 'docs/ACCEPTANCE_ROUTING.md'))

    def test_isolation(self):
        matrix = read(SKILLS / 'taskdock-acceptance/references/acceptance-matrix.md')
        self.assertIn('本轮独立桌面', matrix)
        self.assertNotIn('有就复用', matrix)

    def test_evidence_boundary(self):
        folder = SKILLS / 'taskdock-acceptance'
        validate = runpy.run_path(str(folder / 'scripts/validate_evidence.py'))['validate']
        manifest = json.loads(read(folder / 'assets/templates/evidence.template.json'))
        item = manifest['items'][0]
        for status in ['PASS', 'FAIL', 'BLOCKED']:
            item['status'] = status
            self.assertTrue(validate(ROOT, manifest))
        item['block_reason'] = '缺少构建'
        self.assertEqual(validate(ROOT, manifest), [])

    def test_readonly_audit(self):
        self.assertIn('默认只读', read(SKILLS / 'taskdock-audit-repair/agents/openai.yaml'))
        self.assertIn('默认只读', read(SKILLS / 'spec-one-round-review/SKILL.md'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
