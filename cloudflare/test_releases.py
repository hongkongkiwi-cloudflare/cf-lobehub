import unittest

from releases import stable_history

A, B, C = "a" * 40, "b" * 40, "c" * 40


def release(tag, number, preview=False):
    return dict(tag_name=tag, id=number, draft=False, prerelease=preview)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.rows = [release("v2.0.1-canary.1", 4, True), release("v2.0.0", 3),
                     release("v1.0.1", 2), release("v1.0.0", 1)]
        self.tags = f"{A}\trefs/tags/v1.0.0\n{B}\trefs/tags/v1.0.1\n{C}\trefs/tags/v2.0.0^{{}}"
        self.history = f"v1.0.0 {A} 1\n"

    def test_collect_all_stable_releases_once(self):
        expected = self.history + f"v1.0.1 {B} 2\nv2.0.0 {C} 3\n"
        self.assertEqual(stable_history(self.history, self.rows, self.tags), expected)
        self.assertEqual(stable_history(expected, self.rows, self.tags), expected)

    def test_reject_moved_or_missing_tags_and_incomplete_history(self):
        for rows, tags in [(self.rows, self.tags.replace(A, C)),
                           (self.rows, self.tags.splitlines()[0]),
                           (self.rows[:-1], self.tags),
                           (self.rows[:-1] + [release("v1.0.0", 9)], self.tags)]:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                stable_history(self.history, rows, tags)
