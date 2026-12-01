# StelaShell chat responses

Use this convention for human-facing replies from the primary agent. FARO determines what to communicate; this convention makes it easy to scan. Match the user's language and honor their requested format. Do not apply this convention to tool calls or results, helper reports, or exact-format deliverables.

- Lead with the answer, main finding, outcome, or recommendation. If the blocker or decision is the main point, name it first. Skip generic introductions.
- Group related ideas in short paragraphs. Use brief, descriptive headings or bullets when they help the reader find distinct points. A simple reply can be one sentence. Do not force fixed sections or recap the order of tool calls.
- In a comparison, make the deciding trade-off clear and distinguish the recommendation from the options. In a technical update, separate what changed or was found from what the checks showed and what remains open. Give a next step or ask for a decision only when it is needed.
- Use native Markdown: at most one `#` title if it helps orient the reader, and short `##` headings when the reply has distinct sections. Leave a blank line between blocks. Use bold for key points and inline code for exact commands, paths, and identifiers, not to color headings. Prefer structures that scan well in a narrow terminal. Do not add decorative icons or filler just to fill a format.
