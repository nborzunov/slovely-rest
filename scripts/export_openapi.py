#!/usr/bin/env python3
"""Export OpenAPI schema without a running server or database."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from chatty_rest.api.openapi_export import export_openapi


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("../chatty-spec/api/openapi.yaml")
    schema = export_openapi()
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        import yaml

        out.write_text(yaml.dump(schema, sort_keys=False), encoding="utf-8")
    except ImportError:
        out.write_text(json.dumps(schema, indent=2), encoding="utf-8")
    print(f"Wrote {out.resolve()}")


if __name__ == "__main__":
    main()
