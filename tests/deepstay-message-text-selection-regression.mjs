import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const actions = read('src/components/messages/MessageActions.tsx')
const userMessage = read('src/components/messages/UserMessage.tsx')
const userStyles = read('src/components/messages/UserMessage.module.css')
const markdownStyles = read('src/components/markdown/markdown.css')

const selector = actions.match(/const INTERACTIVE =\s*'([^']+)'/)?.[1]
assert.ok(selector, 'MessageActions must keep its interactive-target selector')
assert.match(selector, /\.ds-markdown/, 'Markdown body long-press must use native text selection')
assert.match(
  selector,
  /\[data-chat-selectable-text\]/,
  'User message body long-press must use native text selection'
)
assert.match(selector, /\bpre\b/, 'Code block long-press behavior must remain unchanged')
assert.match(selector, /\bbutton\b/, 'Message action buttons must keep their existing interaction')
assert.match(
  userMessage,
  /className=\{styles\.bubble\} data-chat-selectable-text=""/,
  'User message body must be marked selectable'
)
assert.match(
  userStyles,
  /\.bubble \{[\s\S]*?-webkit-user-select: text;[\s\S]*?user-select: text;/,
  'User message body must allow WebKit and standard text selection'
)
assert.match(
  markdownStyles,
  /\.ds-markdown \{[\s\S]*?-webkit-user-select: text;[\s\S]*?user-select: text;/,
  'Markdown body must allow WebKit and standard text selection'
)

console.log('Passed native text-selection regression')
