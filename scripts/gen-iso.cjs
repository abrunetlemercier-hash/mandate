const c = require("i18n-iso-countries"); c.registerLocale(require("i18n-iso-countries/langs/en.json"));
const out = {}; for (const [a2, num] of Object.entries(c.getNumericCodes ? {} : {})) {}
const nums = c.getNumericCodes(); // numeric -> alpha2
for (const [num, a2] of Object.entries(nums)) out[a2] = { numeric: num, name: c.getName(a2, "en", { select: "official" }) && c.getName(a2, "en") };
const fs = require("fs"); const M = process.argv[2];
fs.writeFileSync(M + "/public/vendor/iso.json", JSON.stringify(out));
fs.writeFileSync(M + "/src/iso.ts", "// Generated from i18n-iso-countries (MIT). alpha-2 -> { numeric, name }.\nexport const ISO: Record<string, { numeric: string; name: string }> = " + JSON.stringify(out, null, 0) + ";\n");
console.log(Object.keys(out).length, out.DE, out.FR);
