// Build the Claude tool rules from the inputs of the reusable workflow.
// The inputs come from the pinned caller, not from the event. This action checks them before they become tool rules.
// `rules` is the `npm run` and `WebFetch` lines. `verify` is the sentence for the prompts.

/** Letters, digits, `.`, and `-`, then an optional `[1m]`. A space would become another `claude_args` flag. */
const modelPattern = /^[a-z0-9.-]+(?:\[1m\])?$/u;
const scriptPattern = /^[a-z0-9:_-]+$/u;
const domainPattern = /^[a-z0-9.-]+$/u;
/** One quoted rule. A built-in name may have a specifier in parentheses, with no quote inside. */
const rulePattern = /^"[A-Za-z]+(?:\([^"]+\))?"$/u;
/** An MCP rule is the exact name `mcp__<server>__<tool>`, with no specifier. */
const mcpPattern = /^"mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+"$/u;

/**
 * Splits a list as Bash split it, on space, tab, and newline only:
 * another character, for example a carriage return, stays in the word and fails its pattern.
 * @param {string} text
 * @returns {string[]}
 */
function words(text) {
    return text.split(/[ \t\n]+/u).filter(word => word !== '');
}

/**
 * @param {{ scripts: string, extra: string, domains: string, model: string }} inputs
 * @returns {{ model: string, rules: string[], verify: string }}
 */
export function toolRules({ scripts, extra, domains, model }) {
    if (!modelPattern.test(model)) {
        throw new Error(`Bad model: ${model}`);
    }
    const names = words(scripts);
    for (const name of names) {
        if (!scriptPattern.test(name)) {
            throw new Error(`Bad script name: ${name}`);
        }
    }
    if (names.length === 0) {
        throw new Error('verify-scripts is empty.');
    }
    const rules = names.map(name => `"Bash(npm run ${name})"`);
    for (const domain of words(domains)) {
        if (!domainPattern.test(domain)) {
            throw new Error(`Bad domain: ${domain}`);
        }
        rules.push(`"WebFetch(domain:${domain})"`);
    }
    for (const line of extra.split('\n')) {
        if (line === '') {
            continue;
        }
        if (!rulePattern.test(line) && !mcpPattern.test(line)) {
            throw new Error(`Bad tool rule: ${line}`);
        }
        rules.push(line);
    }
    const verify = `Verify with ${names.map(name => `\`npm run ${name}\``).join(', ')}.`;
    return { model, rules, verify };
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 */
export async function toolRulesAction(io) {
    // Each input is checked as the workflow passed it, as the shell did:
    // whitespace around the model or a rule fails the check,
    // and the scripts and the domains are split on space, tab, and newline.
    const { model, rules, verify } = toolRules({
        scripts: io.raw('verify-scripts'),
        extra: io.raw('extra-allowed-tools'),
        domains: io.raw('webfetch-domains'),
        model: io.raw('model'),
    });
    io.info(`Verification: ${verify}`);
    io.output('model', model);
    io.output('rules', rules.join('\n'));
    io.output('verify', verify);
}
