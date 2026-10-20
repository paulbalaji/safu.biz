import assert from "node:assert/strict";

type ResourceError = { key: string | null; text: string; qualified: boolean };
type Pending = { responses: Set<number>; consoles: number[] };

// Test-only accounting. Callers validate endpoint, request and status before crediting a response.
// Console locations have no request ID: multiple pending candidates are deliberately ambiguous.
export class SmokeOptionalErrorLedger {
  private readonly errors: ResourceError[] = [];
  private readonly pending = new Map<string, Pending>();
  private readonly responses = new Set<number>();
  private ambiguous = false;

  private entry(key: string): Pending {
    assert(key.length <= 2048, "Bounded optional error key");
    let value = this.pending.get(key);
    if (!value) {
      assert(this.pending.size < 256, "Bounded optional error keys");
      value = { responses: new Set(), consoles: [] };
      this.pending.set(key, value);
    }
    return value;
  }

  private match(value: Pending) {
    if (value.responses.size > 1 || value.consoles.length > 1) this.ambiguous = true;
    if (value.responses.size !== 1 || value.consoles.length !== 1) return;
    const index = value.consoles.shift();
    assert(index !== undefined);
    const error = this.errors[index];
    assert(error);
    error.qualified = true;
    value.responses.clear();
  }

  response(identity: number, key: string) {
    assert(Number.isSafeInteger(identity) && identity > 0);
    assert(!this.responses.has(identity), "A response may be credited only once");
    assert(this.responses.size < 256, "Bounded optional response evidence");
    this.responses.add(identity);
    const value = this.entry(key);
    value.responses.add(identity);
    this.match(value);
  }

  console(key: string | null, text: string) {
    assert(this.errors.length < 256 && text.length <= 4096, "Bounded browser error ledger");
    const index = this.errors.length;
    this.errors.push({ key, text, qualified: false });
    if (key !== null) {
      const value = this.entry(key);
      value.consoles.push(index);
      this.match(value);
    }
  }

  // Manual assertions still supply their original credits. Reconcile in console order only
  // after all named journeys settle, so late network evidence cannot reorder expected errors.
  expected(manual: readonly string[]): string[] {
    assert(!this.ambiguous, "Ambiguous optional response/console evidence");
    const expected: string[] = [];
    let position = 0;
    for (const error of this.errors) {
      if (error.qualified) expected.push(error.text);
      else if (position < manual.length && error.text === manual[position]) {
        expected.push(error.text);
        position += 1;
      }
    }
    assert.equal(position, manual.length, "Every manual error credit must have a console event");
    // Unknown/surplus events remain absent here and fail the caller's unchanged deepEqual.
    return expected;
  }
}
