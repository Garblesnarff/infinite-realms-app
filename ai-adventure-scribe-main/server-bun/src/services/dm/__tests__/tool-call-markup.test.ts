import { describe, expect, it } from 'bun:test';

import {
  hasToolCallMarkup,
  repairToolCallMarkupReplyText,
  stripToolCallMarkup,
  unwrapToolCallReply,
} from '../../../../../shared/tool-call-markup.js';

const REPLY = { text: 'The fog parts over Leeds Point.', options: ['Wait.', 'Walk on.'] };
const REPLY_JSON = JSON.stringify(REPLY);

describe('#2046 tool-call markup', () => {
  it('detects every tag shape, with or without a namespace prefix', () => {
    for (const tag of [
      '<invoke dm_reply>',
      '<invoke name="dm_reply">',
      '</invoke>',
      '<function_calls>',
      '<parameter name="text">',
      '<ns:invoke name="dm_reply">',
    ]) {
      expect(hasToolCallMarkup(`story ${tag}`)).toBe(true);
    }
    expect(hasToolCallMarkup('You invoke the old gods.')).toBe(false);
  });

  it('unwraps a JSON reply and a parameter-per-field reply', () => {
    expect(unwrapToolCallReply(`<invoke dm_reply>\n${REPLY_JSON}\n</invoke>`)).toEqual(REPLY);
    expect(
      unwrapToolCallReply(
        `<function_calls><invoke name="dm_reply"><parameter name="text">${REPLY.text}</parameter>` +
          `<parameter name="options">${JSON.stringify(REPLY.options)}</parameter></invoke></function_calls>`,
      ),
    ).toEqual(REPLY);
  });

  it('does not treat prose followed by markup, or markup around garbage, as a wrapper', () => {
    expect(unwrapToolCallReply(`${REPLY.text}\n<invoke dm_reply>`)).toBeNull();
    expect(unwrapToolCallReply('<invoke dm_reply>The fog</invoke>')).toBeNull();
  });

  it('repair keeps a clean reply byte-identical', () => {
    expect(repairToolCallMarkupReplyText(REPLY_JSON)).toBe(REPLY_JSON);
  });

  it('repair unwraps a wrapper inside the text field', () => {
    const outer = JSON.stringify({
      text: `<invoke dm_reply>${REPLY_JSON}</invoke>`,
      roll_requests: [],
    });
    expect(JSON.parse(repairToolCallMarkupReplyText(outer))).toEqual({
      text: REPLY.text,
      roll_requests: [],
      options: REPLY.options,
    });
  });

  it('strip never leaves a tag in story text', () => {
    expect(stripToolCallMarkup(`${REPLY.text}\n\n<invoke dm_reply>\n</invoke>`)).toBe(REPLY.text);
    expect(stripToolCallMarkup(`<invoke dm_reply>${REPLY_JSON}</invoke>`)).toBe(REPLY.text);
    expect(stripToolCallMarkup(REPLY.text)).toBe(REPLY.text);
  });

  it('an unclosed tag loses only the tag, never the prose after it', () => {
    expect(stripToolCallMarkup('The door <invoke dm_reply and then the orc laughs.')).toBe(
      'The door  and then the orc laughs.',
    );
  });

  it('stays fast on a long run of tags with no closing >', () => {
    const started = Date.now();
    stripToolCallMarkup('<invoke'.repeat(20000));
    repairToolCallMarkupReplyText('<invoke'.repeat(20000));
    expect(Date.now() - started).toBeLessThan(500);
  });
});
