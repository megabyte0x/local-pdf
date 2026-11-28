import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent / "ios"
project = (root / "LocalPDF.xcodeproj/project.pbxproj").read_text()
spec = (root / "project.yml").read_text()
project_versions = set(re.findall(r'\bMARKETING_VERSION = "?([0-9.]+)"?;', project))
spec_versions = set(re.findall(r'^\s*MARKETING_VERSION:\s*"?([0-9.]+)"?\s*$', spec, re.MULTILINE))
if len(sys.argv) > 1:
    expected = sys.argv[1]
elif len(spec_versions) == 1:
    expected = next(iter(spec_versions))
else:
    sys.exit("Set a single MARKETING_VERSION in project.yml.")

if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", expected) or project_versions != {expected} or spec_versions != {expected}:
    sys.exit(f"Set MARKETING_VERSION to {expected} in project.yml and the checked-in Xcode project.")
if len(sys.argv) == 1:
    print(expected)
