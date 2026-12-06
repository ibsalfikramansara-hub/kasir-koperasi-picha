'use strict';
const ROLES = ['admin', 'kasir', 'kepala', 'pengurus', 'penitip'];

// autoInc=false -> kunci memakai field `key` (settings)
const TABLES = {
  users: { autoInc: true },
  items: { autoInc: true },
  consignors: { autoInc: true },
  consignment_items: { autoInc: true },
  transactions: { autoInc: true },
  transaction_details: { autoInc: true },
  transaction_items: { autoInc: true },
  debts: { autoInc: true },
  cash_flow: { autoInc: true },
  consignor_payouts: { autoInc: true },
  audit_logs: { autoInc: true },
  cash_closures: { autoInc: true },
  settings: { autoInc: false },
};

const ALL = ROLES;
const OPS = ['kasir', 'pengurus', 'admin'];
// Hak akses tabel per peran. r = baca, w = tulis (insert/put). Hapus hanya admin (kecuali audit_logs & users).
const ACL = {
  users:               { r: ['admin'], w: ['admin'] },
  items:               { r: ['admin', 'kasir', 'kepala', 'pengurus'], w: OPS },
  consignors:          { r: ALL, w: OPS },
  consignment_items:   { r: ALL, w: OPS },
  transactions:        { r: ALL, w: OPS },
  transaction_details: { r: ALL, w: OPS },
  transaction_items:   { r: ALL, w: OPS },
  debts:               { r: ['admin', 'kasir', 'kepala', 'pengurus'], w: OPS },
  cash_flow:           { r: ['admin', 'kasir', 'kepala', 'pengurus'], w: ['admin', 'kasir', 'kepala', 'pengurus'] },
  consignor_payouts:   { r: ALL, w: ['admin', 'pengurus'] },
  audit_logs:          { r: ['admin', 'kepala', 'pengurus'], w: ALL }, // hanya insert, tak bisa diubah/dihapus
  cash_closures:       { r: ['admin', 'kasir', 'kepala', 'pengurus'], w: OPS },
  settings:            { r: ALL, w: ['admin', 'pengurus'] },
};

module.exports = { ROLES, TABLES, ACL };
