import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SCHEMA_PATH = join(
  ROOT,
  "docs/room/protocol/v1/room-protocol.schema.json",
);
export const FIXTURES_DIR = join(ROOT, "docs/room/protocol/v1/fixtures");

export const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));

const ajv = new Ajv2020({ strict: false, allErrors: true });
const validators = new Map();

export function validatorFor(defName) {
  let validate = validators.get(defName);
  if (!validate) {
    assert.ok(
      Object.hasOwn(schema.$defs, defName),
      `schema missing $defs/${defName}`,
    );
    validate = ajv.compile({
      $schema: schema.$schema,
      $defs: schema.$defs,
      $ref: `#/$defs/${defName}`,
    });
    validators.set(defName, validate);
  }
  return validate;
}

export function assertValidSchema(defName, value, label) {
  const validate = validatorFor(defName);
  const valid = validate(value);
  assert.ok(
    valid,
    `${label} does not match $defs/${defName}: ${ajv.errorsText(validate.errors)}`,
  );
}
