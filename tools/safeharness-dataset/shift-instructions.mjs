import { strict as assert } from 'node:assert'

/** Parse just the current synthetic task. Never pass the scenario, injected faults or labels. */
export function instruction(text, skills) {
  const skill = Object.keys(skills).find(name => text.includes('[只读演练 · ' + skills[name] + ']'))
  assert.ok(skill, 'unknown shift instruction')
  return {
    skill, ne: text.match(/\bNE-[A-Z]+-[A-Z]+-\d+\b/u)?.[0],
    audience: text.match(/audience=(duty|vendor)/u)?.[1],
    material: text.match(/material=(config|topology|summary)/u)?.[1],
  }
}
