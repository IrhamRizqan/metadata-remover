export interface XmpParseResult {
  digitalSourceType?: string;
  creatorTool?: string;
  software?: string;
  credit?: string;
  description?: string;
  rawXml: string;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function extractXmpField(xml: string, localNames: string[]): string | undefined {
  for (const local of localNames) {
    // Attribute form: prefix:LocalName="value" or LocalName='value'
    const attrRe = new RegExp(
      `(?:^|[\\s<])(?:[a-zA-Z0-9_-]+:)?${local}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`,
      'i',
    );
    const attrMatch = attrRe.exec(xml);
    const attrVal = attrMatch?.[1] ?? attrMatch?.[2];
    if (attrVal) {
      return decodeXmlEntities(attrVal);
    }

    // Self-closing or open element with rdf:resource="..." (common for iptcExt:DigitalSourceType)
    const resourceRe = new RegExp(
      `<(?:[a-zA-Z0-9_-]+:)?${local}\\s+[^>]*?rdf:resource\\s*=\\s*(?:"([^"]+)"|'([^']+)')`,
      'i',
    );
    const resMatch = resourceRe.exec(xml);
    const resVal = resMatch?.[1] ?? resMatch?.[2];
    if (resVal) {
      return decodeXmlEntities(resVal);
    }

    // Element form: <prefix:LocalName ...>...<rdf:li>value</rdf:li>...</prefix:LocalName>
    const elemRe = new RegExp(
      `<(?:[a-zA-Z0-9_-]+:)?${local}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${local}>`,
      'i',
    );
    const elemMatch = elemRe.exec(xml);
    if (elemMatch?.[1]) {
      const inner = elemMatch[1];
      const liResMatch = /<rdf:li\s+[^>]*?rdf:resource\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(inner);
      const liResVal = liResMatch?.[1] ?? liResMatch?.[2];
      if (liResVal) return decodeXmlEntities(liResVal);

      const liMatch = /<rdf:li(?:\s[^>]*)?>([\s\S]*?)<\/rdf:li>/i.exec(inner);
      const text = (liMatch ? liMatch[1] : inner).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const decoded = decodeXmlEntities(text);
      if (decoded) return decoded;
    }
  }
  return undefined;
}

export function parseXmp(xmlText: string): XmpParseResult {
  return {
    digitalSourceType: extractXmpField(xmlText, ['DigitalSourceType']),
    creatorTool: extractXmpField(xmlText, ['CreatorTool']),
    software: extractXmpField(xmlText, ['Software', 'SoftwareAgent']),
    credit: extractXmpField(xmlText, ['Credit', 'Source']),
    description: extractXmpField(xmlText, ['description', 'UserComment']),
    rawXml: xmlText,
  };
}

const IPTC_DATASETS: Record<number, string> = {
  40: 'SpecialInstructions',
  80: 'Byline',
  105: 'Headline',
  110: 'Credit',
  115: 'Source',
  116: 'CopyrightNotice',
  120: 'Caption',
  201: 'DigitalSourceType',
};

const PHOTOSHOP_HEADER = 'Photoshop 3.0\0';

export function parsePhotoshopIptc(app13Payload: Uint8Array): Record<string, string> {
  const fields: Record<string, string> = {};
  if (app13Payload.length < PHOTOSHOP_HEADER.length + 12) return fields;

  let offset = 0;
  const headerStr = utf8Decoder.decode(app13Payload.subarray(0, PHOTOSHOP_HEADER.length));
  if (headerStr === PHOTOSHOP_HEADER) {
    offset = PHOTOSHOP_HEADER.length;
  }

  const view = new DataView(app13Payload.buffer, app13Payload.byteOffset, app13Payload.byteLength);

  while (offset + 12 <= app13Payload.length) {
    // Expect '8BIM' signature
    if (
      app13Payload[offset] !== 0x38 ||
      app13Payload[offset + 1] !== 0x42 ||
      app13Payload[offset + 2] !== 0x49 ||
      app13Payload[offset + 3] !== 0x4d
    ) {
      break;
    }
    const resourceId = view.getUint16(offset + 4, false);
    offset += 6;

    // Pascal string (1-byte length + chars, padded to even total length)
    if (offset >= app13Payload.length) break;
    const nameLen = app13Payload[offset];
    const pascalSize = 1 + nameLen + ((1 + nameLen) & 1);
    offset += pascalSize;

    if (offset + 4 > app13Payload.length) break;
    const dataSize = view.getUint32(offset, false);
    offset += 4;

    if (offset + dataSize > app13Payload.length) break;

    if (resourceId === 0x0404) {
      parseIptcIimBlock(app13Payload.subarray(offset, offset + dataSize), fields);
    }

    offset += dataSize + (dataSize & 1);
  }

  return fields;
}

function parseIptcIimBlock(block: Uint8Array, fields: Record<string, string>): void {
  let pos = 0;
  while (pos + 5 <= block.length) {
    if (block[pos] !== 0x1c) {
      pos++;
      continue;
    }
    const recordNumber = block[pos + 1];
    const datasetNumber = block[pos + 2];
    let size = (block[pos + 3] << 8) | block[pos + 4];
    pos += 5;

    if ((size & 0x8000) !== 0) {
      // Extended dataset length
      const lenBytes = size & 0x7fff;
      if (lenBytes > 4 || pos + lenBytes > block.length) break;
      size = 0;
      for (let i = 0; i < lenBytes; i++) {
        size = (size << 8) | block[pos + i];
      }
      pos += lenBytes;
    }

    if (pos + size > block.length) break;

    if (recordNumber === 2) {
      const name = IPTC_DATASETS[datasetNumber];
      if (name) {
        const val = utf8Decoder.decode(block.subarray(pos, pos + size)).replace(/\0+$/, '').trim();
        if (val) {
          fields[name] = fields[name] ? `${fields[name]}; ${val}` : val;
        }
      }
    }

    pos += size;
  }
}
