#!/usr/bin/env node
/**
 * Generates FICTIONAL customer CSV files for testing the import workflow.
 * All emails use reserved .example / .test domains; phone numbers use Ofcom's
 * drama range (07700 900xxx). Deterministic (seeded) so files are reproducible.
 *   node scripts/generate-sample-contacts.mjs
 */
import { writeFileSync } from "node:fs";

let seed = 20261125;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rand() * a.length)];
const pad = (n) => String(n).padStart(2, "0");
const ukDate = (d) => `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
const daysAgo = (n) => new Date(Date.UTC(2026, 10, 25) - n * 86400000);
const csv = (rows) => rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\r\n") + "\r\n";

const FIRST = ["Alex", "Sam", "Jordan", "Priya", "Tom", "Megan", "Oliver", "Aisha", "Daniel", "Chloe", "Harry", "Fatima", "George", "Lucy", "Mohammed", "Ella", "Jack", "Zara", "Leo", "Isla"];
const LAST = ["Archer", "Bennett", "Clarke", "Dawson", "Ellis", "Fletcher", "Grant", "Hughes", "Iqbal", "Jones", "Khan", "Lewis", "Morgan", "Nash", "O'Neill", "Patel", "Quinn", "Reid", "Shaw", "Turner"];
const JOBS = [["Annual boiler service", "Boiler service"], ["Boiler installation", "Installation"], ["Bathroom refit", "Bathroom"], ["Emergency call-out", "Repairs"], ["Power flush", "Boiler service"], ["Radiator replacement", "Heating"]];

function person(i, domain = "customers.example") {
  const f = pick(FIRST), l = pick(LAST);
  return { f, l, email: `${f}.${l}.${i}@${domain}`.toLowerCase().replace(/'/g, "") };
}

// 1. Clean file (trades-style headers)
{
  const rows = [["Customer Name", "Email", "Last Job", "Service Date", "Telephone", "Marketing", "Consent Date", "Consent Source"]];
  for (let i = 1; i <= 25; i++) {
    const p = person(i), [job] = pick(JOBS);
    const consent = i % 5 === 0 ? ["Yes", ukDate(daysAgo(900)), "Online booking form"] : ["", "", ""];
    rows.push([`${p.f} ${p.l}`, p.email, job, ukDate(daysAgo(Math.floor(rand() * 1100))), `07700 900${String(100 + i).padStart(3, "0")}`, ...consent]);
  }
  writeFileSync("samples/customers-clean.csv", csv(rows));
}

// 2. Messy file (retail-style headers + problems to catch)
{
  const rows = [["First Name", "Surname", "Email Address", "Last Purchase", "Category", "Opt In", "Branch"]];
  rows.push(["Ava", "Lee", "ava.lee@shop.example", "03/04/2024", "Garden", "Yes", "North"]);          // consent without evidence → review
  rows.push(["Ben", "Ray", "BEN.RAY@Shop.Example", "2023-11-30", "Garden", "", "South"]);            // valid, normalised
  rows.push(["Cat", "Moss", "not-an-email", "01/01/2024", "Garden", "", "North"]);                   // invalid email
  rows.push(["Dev", "Shah", "", "01/01/2024", "Patio", "", "North"]);                                 // missing email
  rows.push(["Ben", "Ray", "ben.ray@shop.example", "01/02/2024", "Garden", "", "South"]);            // duplicate in file
  rows.push(["Eve", "Ward", "eve.ward@shop.example", "31/02/2024", "Patio", "", "North"]);           // impossible date → review
  rows.push(["Finn", "Cole", "finn.cole@shop.example", "01/01/2031", "Patio", "", "South"]);         // future date → review
  rows.push(["Gail", "Hart", "gail.hart@shop.example", "15 March 2022", "Decking", "Unsubscribed", "North"]); // opt-out → suppressed
  rows.push(["Hal", "Ives", "hal.ives@shop.example", "", "Decking", "maybe", "South"]);              // unrecognised consent
  rows.push(["Ida", "Jay", "ida.jay@shop.example", "10.10.22", "Garden", "No", "North"]);            // objection → suppressed
  rows.push(["", "", "", "", "", "", ""]);                                                             // blank row (skipped)
  rows.push(["Jo", "Kent", "jo.kent@shop.example", "05/06/2025", "", "Soft opt-in", "South"]);       // soft opt-in → review
  writeFileSync("samples/customers-messy.csv", csv(rows));
}

// 3. Re-import file: same people as the messy file, one previously unsubscribed now says "Yes"
{
  const rows = [["Email", "First Name", "Marketing Consent", "Last Purchase"]];
  rows.push(["gail.hart@shop.example", "Gail", "Yes", "01/01/2025"]);   // suppression must survive
  rows.push(["ben.ray@shop.example", "Benjamin", "", ""]);              // existing → skipped (or fill blanks)
  rows.push(["new.person@shop.example", "Nia", "", "02/02/2024"]);      // new
  writeFileSync("samples/customers-reimport.csv", csv(rows));
}

// 4. Large file: 5,000 contacts with realistic gaps
{
  const rows = [["Customer Ref", "First Name", "Last Name", "Email", "Phone", "Last Service", "Category", "Last Service Date", "Customer Type", "Email Marketing", "Consent Date", "Consent Source", "Notes"]];
  for (let i = 1; i <= 5000; i++) {
    const p = person(i, pick(["customers.example", "mail.example", "home.test"]));
    const [job, cat] = pick(JOBS);
    const hasDate = rand() > 0.12;
    const r = rand();
    const consent = r < 0.25 ? ["Yes", ukDate(daysAgo(400 + Math.floor(rand() * 900))), "Website booking form"] : r < 0.29 ? ["Unsubscribed", "", ""] : r < 0.31 ? ["No", "", ""] : ["", "", ""];
    rows.push([
      `CUST-${String(i).padStart(5, "0")}`, p.f, p.l, p.email, rand() > 0.3 ? `07700 900${String(i % 1000).padStart(3, "0")}` : "",
      job, cat, hasDate ? ukDate(daysAgo(Math.floor(rand() * 1600))) : "", pick(["Residential", "Residential", "Landlord", "Commercial"]),
      ...consent, rand() > 0.9 ? "Prefers morning appointments" : "",
    ]);
  }
  writeFileSync("samples/customers-5000.csv", csv(rows));
}
console.log("Wrote samples/*.csv (fictional data only)");
