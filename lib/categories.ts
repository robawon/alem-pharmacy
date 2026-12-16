import type { DrugCategory } from "./types";

export const DRUG_CATEGORIES: { value: DrugCategory; label: string }[] = [
  { value: "anti_diabetics", label: "Anti Diabetics" },
  { value: "anti_biotic", label: "Anti Biotic" },
  { value: "anti_pain", label: "Anti Pain" },
  { value: "anti_protozal", label: "Anti Protozoal" },
  { value: "cns_drugs", label: "CNS Drugs" },
  { value: "cv", label: "CV" },
  { value: "dermatology", label: "Dermatology" },
  { value: "eye_ear_nasal", label: "Eye-Ear and Nasal Preparation Drugs" },
  { value: "gi", label: "GI" },
  { value: "hormonal_drug", label: "Hormonal Drug" },
  { value: "medical_equipment", label: "Medical Equipment" },
  { value: "respiratory_drug", label: "Respiratory Drug" },
  { value: "vitamins_minerals", label: "Vitamin and Minerals" },
  { value: "cosmetics", label: "Cosmetics" },
];
