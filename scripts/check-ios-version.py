import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent / "ios"
expected = sys.argv[1]
project = (root / "LocalPDF.xcodeproj/project.pbxproj").read_text()
spec = (root / "project.yml").read_text()
project_versions = set(re.findall(r'\bMARKETING_VERSION = "?([0-9.]+)"?;', project))
spec_versions = set(re.findall(r'^\s*MARKETING_VERSION:\s*"?([0-9.]+)"?\s*$', spec, re.MULTILINE))
if project_versions != {expected} or spec_versions != {expected}:
    sys.exit(f"Set MARKETING_VERSION to {expected} in project.yml and the checked-in Xcode project.")
