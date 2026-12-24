import { inlinePlainText, parseMarkdown, type MarkdownBlock } from '../notes/markdown.js';

const xml = (value: string): string =>
  Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 && code !== 9 && code !== 10 && code !== 13 ? '' : character;
  })
    .join('')
    .replace(/[&<>"']/g, (character) => {
      const escaped: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      };
      return escaped[character] ?? character;
    });

function run(text: string, code = false): string {
  const properties = code
    ? '<w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo"/><w:sz w:val="19"/></w:rPr>'
    : '';
  const parts = text
    .split('\n')
    .map((part) => `<w:t xml:space="preserve">${xml(part)}</w:t>`)
    .join('<w:br/>');
  return `<w:r>${properties}${parts}</w:r>`;
}

function paragraph(text: string, style?: string, code = false): string {
  const properties: string[] = [];
  if (style) properties.push(`<w:pStyle w:val="${style}"/>`);
  if (code) properties.push('<w:shd w:val="clear" w:fill="F4F5F6"/>');
  const pPr = properties.length ? `<w:pPr>${properties.join('')}</w:pPr>` : '';
  return `<w:p>${pPr}${run(text, code)}</w:p>`;
}

function table(header: string[], rows: string[][]): string {
  const row = (cells: string[], bold: boolean): string =>
    `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr><w:p>${bold ? '<w:r><w:rPr><w:b/></w:rPr>' : '<w:r>'}<w:t xml:space="preserve">${xml(inlinePlainText(cell))}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="C9CDD2"/>`).join('')}</w:tblBorders></w:tblPr>${row(header, true)}${rows.map((cells) => row(cells, false)).join('')}</w:tbl>`;
}

function blocksXml(blocks: readonly MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      if (block.kind === 'heading')
        return paragraph(inlinePlainText(block.text), `Heading${String(Math.min(block.level, 3))}`);
      if (block.kind === 'paragraph') return paragraph(inlinePlainText(block.text));
      if (block.kind === 'code') return paragraph(block.text, undefined, true);
      if (block.kind === 'quote')
        return blocksXml(block.children).replace(
          /<w:p>/g,
          '<w:p><w:pPr><w:ind w:left="480"/><w:pBdr><w:left w:val="single" w:sz="12" w:color="C5C9CE"/></w:pBdr></w:pPr>',
        );
      if (block.kind === 'list')
        return block.items
          .map((item, index) => {
            const marker =
              item.checked !== null
                ? `${item.checked ? '☑' : '☐'} `
                : block.ordered
                  ? `${String(block.start + index)}. `
                  : '• ';
            return `<w:p><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr>${run(marker + inlinePlainText(item.text))}</w:p>`;
          })
          .join('');
      if (block.kind === 'table') return table(block.header, block.rows);
      return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="C9CDD2"/></w:pBdr></w:pPr></w:p>';
    })
    .join('');
}

const DOCUMENT_NAMESPACES =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function documentXml(markdown: string): Buffer {
  const body = blocksXml(parseMarkdown(markdown));
  const section =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${DOCUMENT_NAMESPACES}><w:body>${body}${section}</w:body></w:document>`,
    'utf8',
  );
}

const styles = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${DOCUMENT_NAMESPACES}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${String(level)}"><w:name w:val="heading ${String(level)}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="160"/><w:outlineLvl w:val="${String(level - 1)}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${String(36 - level * 4)}"/></w:rPr></w:style>`).join('')}</w:styles>`,
  'utf8',
);

interface ZipEntry {
  name: string;
  data: Buffer;
}

let crcTable: Uint32Array | undefined;

function crc32(data: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1)
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of data) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries: readonly ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const checksum = crc32(entry.data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(entry.data.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, entry.data);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8);
    directory.writeUInt16LE(0, 10);
    directory.writeUInt16LE(0, 12);
    directory.writeUInt16LE(33, 14);
    directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(entry.data.length, 20);
    directory.writeUInt32LE(entry.data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + entry.data.length;
  }
  const directoryStart = offset;
  const directorySize = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(directoryStart, 16);
  return Buffer.concat([...local, ...central, end]);
}

/** A genuine, minimal Office Open XML package; no document-generation dependency is needed. */
export function markdownToDocx(markdown: string): Buffer {
  return zip([
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
        'utf8',
      ),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        'utf8',
      ),
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
        'utf8',
      ),
    },
    { name: 'word/document.xml', data: documentXml(markdown) },
    { name: 'word/styles.xml', data: styles },
  ]);
}
