"""Ejecutar con Python 3 y jsonschema 4 instalado. Solo lee datos locales."""
from pathlib import Path
import json
from jsonschema import Draft202012Validator

DIR = Path(__file__).resolve().parent
def read(name):
    return json.loads((DIR / name).read_text(encoding="utf-8"))

tools = read("herramientas.json")["tools"]
cases = read("casos.json")
schemas = {}
for tool in tools:
    name = tool["name"]
    if name in schemas:
        raise ValueError("Herramienta duplicada")
    Draft202012Validator.check_schema(tool["inputSchema"])
    schemas[name] = Draft202012Validator(tool["inputSchema"])
if len(schemas) != 7 or {c["name"] for c in cases["valid"]} != set(schemas):
    raise ValueError("Cobertura de herramientas incompleta")
for expected, group in [(True, "valid"), (False, "invalid")]:
    for pos, entry in enumerate(cases[group], 1):
        if schemas[entry["name"]].is_valid(entry["arguments"]) != expected:
            raise ValueError(f"Caso incoherente en {group}, posición {pos}")
print(f"{len(schemas)} esquemas verificados. {len(cases['valid'])} entradas válidas y {len(cases['invalid'])} inválidas clasificadas correctamente.")

