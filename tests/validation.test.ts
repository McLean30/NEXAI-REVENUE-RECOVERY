import { describe, expect, it } from "vitest";
import {
  EMPTY_CLIENT_FORM,
  isFictionalEmail,
  normaliseUrl,
  validateClientForm,
  type ClientFormValues,
} from "@/lib/validation/client";

const valid: ClientFormValues = {
  ...EMPTY_CLIENT_FORM,
  businessName: "Harbourview Plumbing",
  contactName: "Alex Morgan",
  contactEmail: "Alex@Harbourview.example",
  contactPhone: "01632 960 123",
  industry: "Plumbing & Heating",
  websiteUrl: "www.harbourview.example",
  servicesOffered: "Boiler servicing\nRepairs, Installations\nrepairs",
  approxDatabaseSize: "1,500",
  commissionRate: "7.5",
  status: "onboarding",
  fictionalDataConfirmed: true,
};

describe("validateClientForm", () => {
  it("accepts valid fictional data and normalises it", () => {
    const result = validateClientForm(valid, { demoMode: true });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toMatchObject({
      businessName: "Harbourview Plumbing",
      contactEmail: "alex@harbourview.example",
      websiteUrl: "https://www.harbourview.example",
      servicesOffered: ["Boiler servicing", "Repairs", "Installations"],
      approxDatabaseSize: 1500,
      commissionRate: 7.5,
      status: "onboarding",
    });
  });

  it("reports every missing required field", () => {
    const result = validateClientForm(EMPTY_CLIENT_FORM, { demoMode: true });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(Object.keys(result.errors).sort()).toEqual(
      ["businessName", "commissionRate", "contactEmail", "contactName", "fictionalDataConfirmed", "industry"].sort(),
    );
  });

  it("rejects an invalid email address", () => {
    const result = validateClientForm({ ...valid, contactEmail: "not-an-email" }, { demoMode: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.contactEmail).toMatch(/valid email/i);
  });

  it("rejects real-looking email domains in demo mode only", () => {
    const real = { ...valid, contactEmail: "owner@gmail.com" };
    const demo = validateClientForm(real, { demoMode: true });
    expect(demo.success).toBe(false);
    if (!demo.success) expect(demo.errors.contactEmail).toMatch(/fictional/i);
    expect(validateClientForm(real, { demoMode: false }).success).toBe(true);
  });

  it("requires the fictional-data confirmation in demo mode", () => {
    const result = validateClientForm({ ...valid, fictionalDataConfirmed: false }, { demoMode: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.fictionalDataConfirmed).toBeDefined();
  });

  it.each([
    ["0", /more than 0%/],
    ["50.5", /no more than 50%/],
    ["7.555", /two decimal places/],
    ["ten", /two decimal places/],
  ])("rejects commission %s", (commissionRate, message) => {
    const result = validateClientForm({ ...valid, commissionRate }, { demoMode: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.commissionRate).toMatch(message);
  });

  it("validates phone numbers, websites and database size", () => {
    const result = validateClientForm(
      { ...valid, contactPhone: "12345", websiteUrl: "not a site", approxDatabaseSize: "-4" },
      { demoMode: true },
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.errors.contactPhone).toBeDefined();
    expect(result.errors.websiteUrl).toBeDefined();
    expect(result.errors.approxDatabaseSize).toBeDefined();
  });

  it("allows optional fields to be empty", () => {
    const result = validateClientForm(
      { ...valid, contactPhone: "", websiteUrl: "", approxDatabaseSize: "", servicesOffered: "", businessDescription: "" },
      { demoMode: true },
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.approxDatabaseSize).toBeNull();
      expect(result.data.servicesOffered).toEqual([]);
    }
  });
});

describe("helpers", () => {
  it.each([
    ["a@b.example", true],
    ["a@shop.example.com", true],
    ["a@example.org", true],
    ["a@site.test", true],
    ["a@company.co.uk", false],
    ["a@notexample.com", false],
    ["nope", false],
  ])("isFictionalEmail(%s) = %s", (email, expected) => {
    expect(isFictionalEmail(email)).toBe(expected);
  });

  it("normalises website URLs", () => {
    expect(normaliseUrl(" site.example ")).toBe("https://site.example");
    expect(normaliseUrl("http://site.example")).toBe("http://site.example");
    expect(normaliseUrl("")).toBe("");
  });
});
