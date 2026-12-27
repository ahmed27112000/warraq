'use strict';
/**
 * تعديل ملف الـdocx بعد توليده:
 *  - ضبط حجم خط المعادلات (OMML) ليطابق حجم جسم الورقة.
 *  - تضمين خط IBM Plex Sans Arabic (Regular/Bold) جوه الملف نفسه.
 */
const fs = require('fs');
const path = require('path');
const { readZip, writeZip, get, set } = require('./zipmini');

const FONTS = {
  plex: { name: 'IBM Plex Sans Arabic', regular: 'IBMPlexSansArabic-Regular.ttf', bold: 'IBMPlexSansArabic-Bold.ttf' },
  cairo: { name: 'Cairo', regular: 'Cairo-Regular.ttf', bold: 'Cairo-Bold.ttf' },
  // Amiri مقتطع على المحارف اللي الورقة بتستخدمها فعلاً (خط النسخ بتاع أوراق الامتحان)
  amiri: { name: 'Amiri', regular: 'Amiri-Regular-sub.ttf', bold: 'Amiri-Bold-sub.ttf' },
};
const FONT_NAME = FONTS.plex.name;
const FONT_DIR = path.join(__dirname, '..', 'public', 'assets', 'fonts');

function hexToKey(guid) {
  const hex = guid.replace(/[{}]/g, '').replace(/-/g, '');
  return Buffer.from(hex, 'hex').reverse();
}

/** تشويش الخط بصيغة ODTTF (XOR بأول 32 بايت) */
function obfuscate(ttf, guid) {
  const out = Buffer.from(ttf);
  const key = hexToKey(guid);
  for (let i = 0; i < 32 && i < out.length; i += 1) out[i] ^= key[i % 16];
  return out;
}

function newGuid(seed) {
  const hex = require('crypto').createHash('md5').update(seed).digest('hex').toUpperCase();
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}}`;
}

function postProcess(buffer, { mathSize = 24, embedFonts = true, fontFamily = 'amiri', extraCairo = false } = {}) {
  const FAMILY = FONTS[fontFamily] || FONTS.plex;
  const entries = readZip(buffer);

  const docXml = get(entries, 'word/document.xml');
  if (docXml) {
    const xml = docXml.toString('utf8');
    const rPr = `<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:sz w:val="${mathSize}"/><w:szCs w:val="${mathSize}"/></w:rPr>`;
    let patched = xml.split('<m:r>').join(`<m:r>${rPr}`);
    // علامة التكامل أكبر شوية من الجسم، وحدّيها 80% منه
    const bigSz = Math.round(mathSize * 1.3);
    // محرّك المعادلات بيصغّر الحدّين تلقائيًا (~58%)، فبنكبّر حجم الـrun عشان الناتج يبان 80%
    const limitSz = Math.round(mathSize * 1.55);
    patched = patched.replace(/<m:sSubSup>[\s\S]*?<\/m:sSubSup>/g, (block) => {
      if (!block.includes('<m:t>∫</m:t>')) return block;
      return block
        .replace(/<w:sz w:val="[0-9]+"\/><w:szCs w:val="[0-9]+"\/><\/w:rPr><m:t>∫<\/m:t>/,
          `<w:sz w:val="${bigSz}"/><w:szCs w:val="${bigSz}"/></w:rPr><m:t>∫</m:t>`)
        .replace(new RegExp(`<w:sz w:val="${mathSize}"/><w:szCs w:val="${mathSize}"/></w:rPr>`, 'g'),
          `<w:sz w:val="${limitSz}"/><w:szCs w:val="${limitSz}"/></w:rPr>`);
    });
    // m:nary: ترتيب naryPr القياسي (chr, limLoc, grow, ctrlPr) + حجم display للعلامة والحدود
    const narySz = Math.round(mathSize * 2.6);
    const ctrl = `<m:ctrlPr><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:sz w:val="${narySz}"/><w:szCs w:val="${narySz}"/></w:rPr></m:ctrlPr>`;
    // مسافة رقيقة جوه الحدود عشان تزحزح الأرقام عن جسم العلامة (WPS مش بيحسب ctrlPr)
    patched = patched.replace(/<m:sub>(?!<m:r><w:rPr>[\s\S]{0,120}?<m:t>\u2009)/g, '<m:sub><m:r><m:t>\u2009</m:t></m:r>');
    patched = patched.replace(/<m:sup>(?!<m:r><w:rPr>[\s\S]{0,120}?<m:t>\u2009)/g, '<m:sup><m:r><m:t>\u2009</m:t></m:r>');
    patched = patched.replace(/<m:naryPr[\s\S]*?<\/m:naryPr>|<m:naryPr\/>/g, (blk) => {
      const lim = /<m:limLoc[^>]*\/>/.exec(blk);
      return `<m:naryPr><m:chr m:val="∫"/>${lim ? lim[0] : '<m:limLoc m:val="undOvr"/>'}<m:grow m:val="1"/>${ctrl}</m:naryPr>`;
    });
    set(entries, 'word/document.xml', Buffer.from(patched, 'utf8'));
  }

  if (!embedFonts) return writeZip(entries);

  const regular = path.join(FONT_DIR, FAMILY.regular);
  const bold = path.join(FONT_DIR, FAMILY.bold);
  if (!fs.existsSync(regular) || !fs.existsSync(bold)) return writeZip(entries);

  const gRegular = newGuid(`${fontFamily}-regular`);
  const gBold = newGuid(`${fontFamily}-bold`);
  set(entries, 'word/fonts/font1.odttf', obfuscate(fs.readFileSync(regular), gRegular));
  set(entries, 'word/fonts/font2.odttf', obfuscate(fs.readFileSync(bold), gBold));

  // العلاقات الخاصة بالخطوط لازم تكون في rels بتاعة fontTable نفسه (document.xml.rels مش بتتحسب هنا)
  const fontRelsPath = 'word/_rels/fontTable.xml.rels';
  const fontRels = get(entries, fontRelsPath);
  const relXml = (id, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="${target}"/>`;
  let relsOut = null;
  if (fontRels) {
    relsOut = fontRels.toString('utf8');
  } else {
    relsOut = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  }
  if (!relsOut.includes('fonts/font1.odttf')) {
    const add = `${relXml('rIdFont1', 'fonts/font1.odttf')}${relXml('rIdFont2', 'fonts/font2.odttf')}`;
    if (relsOut.includes('</Relationships>')) {
      relsOut = relsOut.replace('</Relationships>', `${add}</Relationships>`);
    } else {
      // العلاقات فاضية ومقفولة على نفسها <Relationships .../>
      relsOut = relsOut.replace(/<Relationships\b([^>]*)\/>/, `<Relationships$1>${add}</Relationships>`);
    }
    set(entries, fontRelsPath, Buffer.from(relsOut, 'utf8'));
  }

  let fontTableAfter = null;
  const fontTable = get(entries, 'word/fontTable.xml');
  if (fontTable) {
    let xml = fontTable.toString('utf8');
    if (!xml.includes('embedRegular')) {
      const entry = `<w:font w:name="${FAMILY.name}"><w:panose1 w:val="020B0503020204020204"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/><w:embedRegular r:id="rIdFont1" w:fontKey="${gRegular}"/><w:embedBold r:id="rIdFont2" w:fontKey="${gBold}"/></w:font>`;
      xml = xml.replace(new RegExp(`<w:font w:name="${FAMILY.name}"[\\s\\S]*?</w:font>`), '');
      if (xml.includes('</w:fonts>')) {
        xml = xml.replace('</w:fonts>', `${entry}</w:fonts>`);
      } else {
        // <w:fonts .../> فاضي — بنفتحه ونحط الخط
        xml = xml.replace(/<w:fonts\b([^>]*)\/>/, `<w:fonts$1>${entry}</w:fonts>`);
      }
      set(entries, 'word/fontTable.xml', Buffer.from(xml, 'utf8'));
      fontTableAfter = xml;
    }
  }

  // تضمين خط إضافي (Cairo) للأرقام العربية-الهندية جنب الخط الأساسي
  if (extraCairo && FAMILY.name !== FONTS.cairo.name) {
    const cReg = path.join(FONT_DIR, FONTS.cairo.regular);
    const cBold = path.join(FONT_DIR, FONTS.cairo.bold);
    const ftXml = fontTableAfter != null ? fontTableAfter : ((get(entries, 'word/fontTable.xml') || Buffer.from('')).toString('utf8'));
    if (fs.existsSync(cReg) && fs.existsSync(cBold) && ftXml && !ftXml.includes('w:name="Cairo"')) {
      const g1 = newGuid('cairo-regular');
      const g2 = newGuid('cairo-bold');
      set(entries, 'word/fonts/font3.odttf', obfuscate(fs.readFileSync(cReg), g1));
      set(entries, 'word/fonts/font4.odttf', obfuscate(fs.readFileSync(cBold), g2));
      const relNow = relsOut != null ? relsOut : ((get(entries, fontRelsPath) || Buffer.from('')).toString('utf8'));
      let rl = relNow;
      if (rl && !rl.includes('fonts/font3.odttf')) {
        rl = rl.replace('</Relationships>', `${relXml('rIdFont3', 'fonts/font3.odttf')}${relXml('rIdFont4', 'fonts/font4.odttf')}</Relationships>`);
        set(entries, fontRelsPath, Buffer.from(rl, 'utf8'));
      }
      const entry = `<w:font w:name="Cairo"><w:panose1 w:val="020B0503020204020204"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/><w:embedRegular r:id="rIdFont3" w:fontKey="${g1}"/><w:embedBold r:id="rIdFont4" w:fontKey="${g2}"/></w:font>`;
      set(entries, 'word/fontTable.xml', Buffer.from(ftXml.replace('</w:fonts>', `${entry}</w:fonts>`), 'utf8'));
    }
  }

  const types = get(entries, '[Content_Types].xml');
  if (types) {
    let xml = types.toString('utf8');
    if (!xml.includes('Extension="odttf"')) {
      xml = xml.replace('</Types>', '<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/></Types>');
      set(entries, '[Content_Types].xml', Buffer.from(xml, 'utf8'));
    }
  }

  const settings = get(entries, 'word/settings.xml');
  if (settings) {
    let xml = settings.toString('utf8');
    if (!xml.includes('embedTrueTypeFonts')) {
      xml = xml.replace('</w:settings>', '<w:embedTrueTypeFonts/><w:saveSubsetFonts w:val="false"/></w:settings>');
      set(entries, 'word/settings.xml', Buffer.from(xml, 'utf8'));
    }
  }

  return writeZip(entries);
}

module.exports = { postProcess, obfuscate, newGuid };
