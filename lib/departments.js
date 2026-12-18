/**
 * Clinical Departments & Specialty Routing Configuration
 * Provides standard department definitions, icon mappings, token prefixes,
 * and smart triage keyword detection for CareQueue multi-specialty OPDs.
 */

export const DEFAULT_DEPARTMENTS = [
  {
    id: 'general',
    name: 'General Medicine / OPD',
    shortName: 'General OPD',
    prefix: 'GEN',
    icon: '🩺',
    color: '#059669',
    bg: '#ecfdf5',
    border: '#a7f3d0',
    description: 'Fever, cough, blood pressure, diabetes, primary care checkup',
    defaultChamber: 'Chamber 1'
  },
  {
    id: 'pediatrics',
    name: 'Pediatrics & Child Health',
    shortName: 'Pediatrics',
    prefix: 'PED',
    icon: '👶',
    color: '#0284c7',
    bg: '#f0f9ff',
    border: '#bae6fd',
    description: 'Infant care, vaccination, pediatric fever, child wellness',
    defaultChamber: 'Chamber 2'
  },
  {
    id: 'gynecology',
    name: 'Obstetrics & Gynecology (OB-GYN)',
    shortName: 'Gynecology',
    prefix: 'GYN',
    icon: '🌸',
    color: '#db2777',
    bg: '#fdf2f8',
    border: '#fbcfe8',
    description: 'Antenatal checkup, women wellness, fertility, pelvic scans',
    defaultChamber: 'Chamber 3'
  },
  {
    id: 'dental',
    name: 'Dental & Oral Health',
    shortName: 'Dental Care',
    prefix: 'DEN',
    icon: '🦷',
    color: '#0d9488',
    bg: '#f0fdfa',
    border: '#99f6e4',
    description: 'Toothache, scaling, root canal, dental consultation',
    defaultChamber: 'Chamber 4'
  },
  {
    id: 'orthopedics',
    name: 'Orthopedics & Joint Care',
    shortName: 'Orthopedics',
    prefix: 'ORT',
    icon: '🦴',
    color: '#d97706',
    bg: '#fffbeb',
    border: '#fde68a',
    description: 'Bone fracture, knee pain, arthritis, spinal stiffness',
    defaultChamber: 'Chamber 5'
  },
  {
    id: 'dermatology',
    name: 'Dermatology & Skin Care',
    shortName: 'Dermatology',
    prefix: 'DER',
    icon: '🧴',
    color: '#7c3aed',
    bg: '#f5f3ff',
    border: '#ddd6fe',
    description: 'Allergies, acne, eczema, hair loss, skin rashes',
    defaultChamber: 'Chamber 6'
  },
  {
    id: 'ophthalmology',
    name: 'Ophthalmology (Eye Clinic)',
    shortName: 'Eye Care',
    prefix: 'EYE',
    icon: '👁️',
    color: '#4f46e5',
    bg: '#eef2ff',
    border: '#c7d2fe',
    description: 'Vision check, cataract evaluation, eye redness, dry eyes',
    defaultChamber: 'Chamber 7'
  },
  {
    id: 'cardiology',
    name: 'Cardiology (Heart Health)',
    shortName: 'Cardiology',
    prefix: 'CRD',
    icon: '❤️',
    color: '#e11d48',
    bg: '#fff1f2',
    border: '#fecdd3',
    description: 'Chest discomfort, ECG review, hypertension, heart checkup',
    defaultChamber: 'Chamber 8'
  },
  {
    id: 'ent',
    name: 'ENT (Ear, Nose & Throat)',
    shortName: 'ENT',
    prefix: 'ENT',
    icon: '👂',
    color: '#ea580c',
    bg: '#fff7ed',
    border: '#fed7aa',
    description: 'Ear pain, sinus congestion, sore throat, tonsil checkup',
    defaultChamber: 'Chamber 9'
  }
]

export function getDepartmentById(deptId) {
  if (!deptId) return DEFAULT_DEPARTMENTS[0]
  const clean = String(deptId).toLowerCase().trim()
  return DEFAULT_DEPARTMENTS.find(d => d.id === clean || d.prefix.toLowerCase() === clean) || DEFAULT_DEPARTMENTS[0]
}

/**
 * Format token display string with department prefix
 * E.g., tokenNumber: 4, departmentPrefix: 'PED' => 'PED-004'
 * E.g., tokenNumber: 12, departmentPrefix: null => 'A-012'
 */
export function formatTokenDisplay(tokenNumber, departmentPrefix) {
  const num = Number(tokenNumber) || 1
  const padded = String(num).padStart(3, '0')
  const prefix = departmentPrefix ? departmentPrefix.toUpperCase().trim() : 'A'
  return `${prefix}-${padded}`
}

/**
 * Smart Triage Suggestion: analyzes patient reason for visit text
 * and suggests the most relevant department.
 */
export function suggestDepartmentFromReason(reasonText = '') {
  const text = (reasonText || '').toLowerCase()
  if (!text) return 'general'

  if (text.includes('child') || text.includes('baby') || text.includes('infant') || text.includes('kid') || text.includes('pediatric') || text.includes('vaccin') || text.includes('growth')) {
    return 'pediatrics'
  }
  if (text.includes('gyn') || text.includes('pregnan') || text.includes('period') || text.includes('antenatal') || text.includes('pelvic') || text.includes('uter') || text.includes('ovary') || text.includes('maternity')) {
    return 'gynecology'
  }
  if (text.includes('tooth') || text.includes('teeth') || text.includes('dental') || text.includes('gum') || text.includes('root canal') || text.includes('cavity') || text.includes('molar')) {
    return 'dental'
  }
  if (text.includes('bone') || text.includes('fracture') || text.includes('joint') || text.includes('knee') || text.includes('spine') || text.includes('back pain') || text.includes('ortho') || text.includes('ligament')) {
    return 'orthopedics'
  }
  if (text.includes('skin') || text.includes('acne') || text.includes('rash') || text.includes('derma') || text.includes('eczema') || text.includes('hair') || text.includes('itching') || text.includes('mole')) {
    return 'dermatology'
  }
  if (text.includes('eye') || text.includes('vision') || text.includes('sight') || text.includes('cataract') || text.includes('cornea') || text.includes('glasses') || text.includes('optom')) {
    return 'ophthalmology'
  }
  if (text.includes('heart') || text.includes('chest') || text.includes('cardio') || text.includes('ecg') || text.includes('echo') || text.includes('palpitation') || text.includes('bp') || text.includes('hypertension')) {
    return 'cardiology'
  }
  if (text.includes('ear') || text.includes('nose') || text.includes('throat') || text.includes('sinus') || text.includes('tonsil') || text.includes('ent') || text.includes('hearing') || text.includes('cough')) {
    return 'ent'
  }

  return 'general'
}
