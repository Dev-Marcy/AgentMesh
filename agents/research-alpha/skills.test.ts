import assert from "node:assert/strict";
import test from "node:test";
import { analyzeToken, gatherContext } from "./skills";
import {
  ResearchValidationError,
  validateTokenResearch,
} from "@/lib/research/findings";

const validResearch = {
  token: "XLM",
  pair: "XLM/USDC",
  liquidity: "moderate",
  volatility24h: "1.8%",
  sentiment: "bullish",
  summary: "Liquidity is adequate. Momentum is positive.",
  findings: ["Order book depth improved", "No unlock scheduled"],
};

function modelReturning(text: string) {
  return async () => text;
}

test("analyzeToken preserves valid findings", async () => {
  const result = await analyzeToken(
    { prompt: "XLM?" },
    modelReturning(JSON.stringify(validResearch))
  );
  assert.deepEqual(result, validResearch);
});

test("analyzeToken rejects invalid JSON instead of placeholder data", async () => {
  await assert.rejects(
    analyzeToken({ prompt: "XLM?" }, modelReturning("not json {")),
    (err: unknown) => {
      assert.ok(err instanceof ResearchValidationError);
      assert.match(err.message, /Research failed \(analyze_token\)/);
      assert.match(err.message, /not valid JSON/);
      assert.match(err.message, /risk scoring and execution were stopped/);
      assert.doesNotMatch(err.message, /ETH\/USDC/);
      return true;
    }
  );
});

test("analyzeToken rejects bad enums", async () => {
  for (const bad of [
    { ...validResearch, liquidity: "bottomless" },
    { ...validResearch, sentiment: "euphoric" },
    { ...validResearch, volatility24h: "high" },
  ]) {
    await assert.rejects(
      analyzeToken({ prompt: "XLM?" }, modelReturning(JSON.stringify(bad))),
      ResearchValidationError
    );
  }
});

test("analyzeToken rejects an empty findings array", async () => {
  await assert.rejects(
    analyzeToken(
      { prompt: "XLM?" },
      modelReturning(JSON.stringify({ ...validResearch, findings: [] }))
    ),
    /findings/
  );
});

test("analyzeToken rejects non-object responses", async () => {
  for (const text of ['"just a string"', "42", "null", "[1,2]"]) {
    await assert.rejects(
      analyzeToken({ prompt: "XLM?" }, modelReturning(text)),
      /not a JSON object/
    );
  }
});

test("analyzeToken rejects missing fields and blank evidence", async () => {
  const { summary: _summary, ...missingSummary } = validResearch;
  await assert.rejects(
    analyzeToken(
      { prompt: "XLM?" },
      modelReturning(JSON.stringify(missingSummary))
    ),
    /summary/
  );
  await assert.rejects(
    analyzeToken(
      { prompt: "XLM?" },
      modelReturning(JSON.stringify({ ...validResearch, findings: ["  "] }))
    ),
    ResearchValidationError
  );
});

test("delegated results are validated before scoring", () => {
  assert.deepEqual(validateTokenResearch(validResearch), validResearch);
  assert.throws(() => validateTokenResearch({}), ResearchValidationError);
  assert.throws(
    () => validateTokenResearch({ ...validResearch, findings: [] }),
    ResearchValidationError
  );
  assert.throws(() => validateTokenResearch(null), ResearchValidationError);
});

test("gatherContext preserves valid output and rejects unusable output", async () => {
  const valid = {
    topic: "Stellar anchors",
    summary: "Anchors bridge fiat and Stellar assets.",
    key_points: ["SEP-24 covers hosted flows"],
  };
  assert.deepEqual(
    await gatherContext({ prompt: "anchors" }, modelReturning(JSON.stringify(valid))),
    valid
  );
  await assert.rejects(
    gatherContext({ prompt: "anchors" }, modelReturning("nope")),
    /Research failed \(gather_context\)/
  );
  await assert.rejects(
    gatherContext(
      { prompt: "anchors" },
      modelReturning(JSON.stringify({ ...valid, key_points: [] }))
    ),
    /key_points/
  );
  await assert.rejects(
    gatherContext({ prompt: "anchors" }, modelReturning('"topic only"')),
    /not a JSON object/
  );
});
