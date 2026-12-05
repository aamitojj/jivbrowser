'use strict';
// electron-builder afterPack hook: stamp the Jiv Browser icon and version info into "Jiv Browser.exe" with
// resedit (pure JavaScript, no wine/rcedit needed). This does NOT code-sign the exe.
const fs = require('fs');
const path = require('path');

async function stamp(exePath, { version, iconPath }) {
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1; const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, icon.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  vi.setFileVersion(a, b, c, 0, 1033); vi.setProductVersion(a, b, c, 0, 1033);
  const lng = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setStringValues(lng, { ProductName: 'Jiv Browser', FileDescription: 'Jiv Browser', CompanyName: 'Jiv Browser project', InternalName: 'Jiv Browser', OriginalFilename: 'Jiv Browser.exe', LegalCopyright: 'Jiv Browser project', FileVersion: version, ProductVersion: version });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  await stamp(exe, { version: ctx.packager.appInfo.version, iconPath: path.join(__dirname, '..', 'build', 'icon.ico') });
  console.log('  • stamped icon + version info into', path.basename(exe));
};
exports.stamp = stamp;
