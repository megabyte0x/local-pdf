"""Check that project.yml and the checked-in Xcode project share one MARKETING_VERSION.

With no argument, print the version; with a release version argument, require that version.
"""
import re
import sys
from pathlib import Path

ios_root = Path(__file__).resolve().parent.parent / "ios"
semantic_version = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
project_version = re.compile(r'\bMARKETING_VERSION = "?([0-9.]+)"?;')
spec_version = re.compile(r'^\s*MARKETING_VERSION:\s*"?([0-9.]+)"?\s*$', re.MULTILINE)


def read_versions():
    project = (ios_root / "LocalPDF.xcodeproj/project.pbxproj").read_text()
    spec = (ios_root / "project.yml").read_text()
    return set(project_version.findall(project)), set(spec_version.findall(spec))


def select_expected(argv, spec_versions):
    if len(argv) > 1:
        return argv[1]
    if len(spec_versions) == 1:
        return next(iter(spec_versions))
    sys.exit("Set a single MARKETING_VERSION in project.yml.")


def main(argv):
    assert len(argv) >= 1, argv
    project_versions, spec_versions = read_versions()
    expected = select_expected(argv, spec_versions)
    matches = (
        semantic_version.fullmatch(expected) is not None
        and project_versions == {expected}
        and spec_versions == {expected}
    )
    if not matches:
        sys.exit(
            f"Set MARKETING_VERSION to {expected} in project.yml and the checked-in Xcode project."
        )
    if len(argv) == 1:
        print(expected)


if __name__ == "__main__":
    main(sys.argv)
