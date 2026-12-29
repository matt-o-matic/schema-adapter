// Word XML to Markdown, and the Markdown table writer.
function escapeMarkdownCell(value) {
    return String(value).replace(/\\/gu, "\\\\").replace(/\|/gu, "\\|").replace(/\s+/gu, " ").trim();
}
/** With `keepWidths`, a short row stays short, so a later step can see that it does not line up. */
export function markdownTable(rows, keepWidths = false) {
    const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
    if (!width)
        return "";
    const line = (cells) => `| ${cells.join(" | ")} |`;
    const lines = rows.map((row) => line(Array.from({ length: keepWidths ? row.length : width }, (_value, index) => escapeMarkdownCell(row[index] ?? ""))));
    lines.splice(1, 0, line(Array(keepWidths ? rows[0].length : width).fill("---")));
    return lines.join("\n");
}
export function stripInertOfficeXml(xmlText) {
    return xmlText.replace(/<[^>]+>/gu, " ").replace(/&(?:amp|lt|gt|quot|apos);/gu, " ").replace(/[\s\u0000]+/gu, " ").trim();
}
export function wordXmlToMarkdown(xmlText) {
    const blocks = [];
    const blockPattern = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/gu;
    for (const [blockXml] of xmlText.matchAll(blockPattern)) {
        if (/^<w:tbl[\s>]/u.test(blockXml)) {
            const grid = [];
            const above = [];
            for (const [rowXml] of blockXml.matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/gu)) {
                const cells = [];
                // Cells that a row leaves out at its start still take up grid columns.
                for (let skip = Number(/<w:gridBefore\s[^>]*w:val="(\d{1,4})"/u.exec(rowXml)?.[1] ?? 0); skip > 0; skip--) cells.push("");
                for (const [cellXml] of rowXml.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/gu)) {
                    const properties = /<w:tcPr>[\s\S]*?<\/w:tcPr>/u.exec(cellXml)?.[0] ?? "";
                    const merge = /<w:vMerge(?:\s[^>]*)?\/>/u.exec(properties)?.[0];
                    const text = [...cellXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/gu)]
                        .map(([paragraphXml]) => wordRunsToText(paragraphXml, true).trim())
                        .filter(Boolean)
                        .join(" ");
                    const column = cells.length;
                    // A merge down applies to every row it covers. A merge across leaves blanks on its right.
                    const value = merge && !/"restart"/u.test(merge) ? above[column] ?? "" : text;
                    above[column] = value;
                    cells.push(value);
                    for (let span = Number(/<w:gridSpan\s[^>]*w:val="(\d{1,4})"/u.exec(properties)?.[1] ?? 1); span > 1; span--) {
                        above[cells.length] = "";
                        cells.push("");
                    }
                }
                if (cells.some((cell) => cell.trim())) grid.push(cells);
            }
            const rows = grid.length ? [markdownTable(grid, true)] : [];
            if (rows.length)
                blocks.push({ kind: "block", text: rows.join("\n") });
            continue;
        }
        const propertiesXml = /<w:pPr>[\s\S]*?<\/w:pPr>/u.exec(blockXml)?.[0] ?? "";
        const style = /<w:pStyle\s[^>]*?w:val="([^"]*)"/u.exec(propertiesXml)?.[1] ?? "";
        const text = wordRunsToText(blockXml).replace(/^[ \t]+|[ \t]+$/gu, "");
        if (!text)
            continue;
        const headingDepth = /^Heading([1-9])$/u.exec(style)?.[1];
        const headingLevel = style === "Title" ? 1 : headingDepth ? Math.min(Number(headingDepth) + 1, 6) : 0;
        if (headingLevel)
            blocks.push({ kind: "block", text: `${"#".repeat(headingLevel)} ${text}` });
        else if (/^List/u.test(style) || /<w:numPr\b/u.test(propertiesXml))
            blocks.push({ kind: "list", text: `- ${text}` });
        else
            blocks.push({ kind: "block", text });
    }
    if (!blocks.length)
        return undefined;
    return blocks
        .map((block, index) => (index === 0 ? "" : block.kind === "list" && blocks[index - 1]?.kind === "list" ? "\n" : "\n\n") + block.text)
        .join("");
}
function wordRunsToText(paragraphXml, plain = false) {
    const runs = [];
    for (const [runXml] of paragraphXml.matchAll(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/gu)) {
        const properties = /<w:rPr>[\s\S]*?<\/w:rPr>/u.exec(runXml)?.[0] ?? "";
        let text = "";
        for (const [piece] of runXml.matchAll(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<w:tab(?:\s[^>]*)?\/>/gu)) {
            if (piece.startsWith("<w:br") || piece.startsWith("<w:cr"))
                text += "\n";
            else if (piece.startsWith("<w:tab"))
                text += "\t";
            else
                text += decodeEntities(piece.replace(/^<w:t(?:\s[^>]*)?>/u, "").replace(/<\/w:t>$/u, ""));
        }
        if (!text)
            continue;
        const run = {
            bold: hasRunFlag(properties, "b"),
            italic: hasRunFlag(properties, "i"),
            underline: hasRunFlag(properties, "u"),
            text,
        };
        const previous = runs.at(-1);
        if (previous && previous.bold === run.bold && previous.italic === run.italic && previous.underline === run.underline)
            previous.text += run.text;
        else
            runs.push(run);
    }
    return runs.map((run) => {
        if (plain)
            return run.text;
        let wrapped = run.text;
        if (run.italic)
            wrapped = wrapRunText(wrapped, "*", "*");
        if (run.bold)
            wrapped = wrapRunText(wrapped, "**", "**");
        if (run.underline)
            wrapped = wrapRunText(wrapped, "<u>", "</u>");
        return wrapped;
    }).join("");
}
function hasRunFlag(runProperties, name) {
    const flag = new RegExp(`<w:${name}(?:\\s([^>]*?))?/>`, "u").exec(runProperties);
    return Boolean(flag) && !/w:val="(?:false|none|0)"/u.test(flag?.[1] ?? "");
}
function wrapRunText(value, before, after) {
    const parts = /^(\s*)([\s\S]*?)(\s*)$/u.exec(value);
    return parts?.[2] ? `${parts[1]}${before}${parts[2]}${after}${parts[3]}` : value;
}
export function decodeEntities(value) {
    return value
        .replace(/&#x([0-9a-f]{1,6});/giu, (_match, hex) => safeCodePoint(Number.parseInt(hex, 16)))
        .replace(/&#(\d{1,7});/gu, (_match, decimal) => safeCodePoint(Number.parseInt(decimal, 10)))
        .replace(/&(amp|lt|gt|quot|apos);/gu, (_match, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name] ?? " ");
}
function safeCodePoint(value) {
    return Number.isInteger(value) && value >= 0x20 && value !== 0x7f && value <= 0x10_ffff && (value < 0xd800 || value > 0xdfff)
        ? String.fromCodePoint(value)
        : " ";
}
