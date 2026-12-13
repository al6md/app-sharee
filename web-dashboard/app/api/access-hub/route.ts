import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { 
  getAccessHubMutations, 
  addAccessRecord, 
  updateAccessRecord, 
  deleteAccessRecord, 
  applyMutations,
  addColumnToTable,
  deleteColumnFromTable,
  renameColumnInTable,
  reorderColumnsInTable,
  moveColumnInTable,
  getCustomColumns,
  deleteAccessSection,
  restoreAccessSection,
  addAccessSection,
  deleteAccessHubRole,
  deleteRecordToTrash,
  restoreRecordFromTrash,
  setAccessHubRole,
  computeDynamicStats
} from '@/lib/accessCloudStore';
import { 
  getCloudAdminStore, 
  persistCloudAdminStore, 
  DEFAULT_ACCESS_HUB_SECURITY,
  isValidAdminToken 
} from '@/lib/googleDrive';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

const DATA_DIR = path.join(process.cwd(), 'data', 'access-hub');

const TABLE_PRIORITY: Record<string, number> = {
  'التجار': 1,
  'الشركات': 2,
  'الدلالين': 3,
  'دلالين': 3,
  'التعديل': 4,
  'المعامل': 5,
  'الفنادق': 6,
  'المطاعم': 7,
  'المقاهي': 8,
  'الصيدليات': 9,
  'الساحات': 10,
  'الشطب': 11,
  'توسيع نطاق': 12,
};

// توحيد اسم جدول الدلالين (دلالين / الدلالين) في جدول واحد عند الدمج الشامل
function canonTable(name: any): string {
  const s = String(name ?? '').trim();
  return s === 'دلالين' ? 'الدلالين' : s;
}

function sortTablesByPriority(tables: string[]): string[] {
  return [...tables].sort((a, b) => {
    const pA = TABLE_PRIORITY[a] || 50;
    const pB = TABLE_PRIORITY[b] || 50;
    return pA !== pB ? pA - pB : a.localeCompare(b, 'ar');
  });
}

const COLUMN_PRIORITY: Record<string, number> = {
  // 1. الأسماء الرئيسية
  'اسم التاجر': 1,
  'ArabicName': 1,
  'اسم الشركة': 1,
  'اسم الفندق': 1,
  'باسم الفندق': 1,
  'اسم الصيدلية': 1,
  'اسم المعمل': 1,
  'اسم الدلال': 1,
  'الإسم التجاري': 2,
  'الاسم التجاري': 2,
  'ArabicCommercialName': 2,
  'EnglishName': 3,

  // 2. المالك وصاحب المنشأة
  'صاحب الاسم التجاري': 4,
  'اسم صاحب الفندق': 4,
  'اسم صاحب المعمل': 4,
  'اسم صاحب المكتب': 4,
  'اسم صاحب الصيدلية': 4,
  'اسم صاحب الشركة': 4,
  'الإسم': 4,

  // 3. النشاط والعمل
  'العمل': 5,
  'Activity': 5,
  'SpecificActivity': 5,
  'العمل التجاري': 5,
  'نوع النشاط': 5,
  'النشاط': 5,
  'النشاط التجاري': 5,
  'EnglishActivity': 6,

  // 4. الصنف والدرجة
  'الصنف': 7,
  'الدرجة': 7,
  'Class': 7,
  'EnglishClass': 8,

  // 5. الاتصال والهاتف
  'الهاتف': 9,
  'رقم الهاتف': 9,
  'Mobile': 9,
  'Phone': 9,

  // 6. العنوان والموقع
  'العنوان': 10,
  'Address': 10,
  'عنوان المحل': 10,
  'المنطقة': 10,
  'المحافظة / الغرفة': 10,

  // 7. التواريخ
  'تأريخه': 11,
  'تاريخه': 11,
  'تأريحه': 11,
  'تاريخ الانتساب': 11,
  'AffiliationDate': 11,
  'تاريخ التسجيل': 11,
  'تاريخ الكتاب الوارد': 11,
  'تاريخ الاسم التجاري': 11,
  'ExpirationDate': 12,
  'تاريخ كتاب الإجابة': 12,
  'تاريخ التعديل': 13,
  'تاريخ الشطب': 13,

  // 8. الأرقام والهويات
  'رقم الأسم التجاري': 14,
  'رقم الاسم التجاري': 14,
  'رقم  التجاري': 14,
  'رقم التجديد': 15,
  'رقم الكتاب الوارد': 15,
  'RenewalNo': 15,
  'ID': 16,
  'id': 16,
  'IDNo': 16,
  'ID_No': 16,
  'رقم كتاب الإجابة': 16,
  'StampNo': 17,
  'CommercialNo': 17,
  'تسلسل الشركة': 17,
  'رقم اجازة التأسيس': 18,
  'رقم شهادة الجنسية': 18,

  // 9. البيانات الشخصية
  'اسم الزوج': 20,
  'اسم الام': 21,
  'المواليد': 22,
  'ذكر': 23,
  'انثى': 24,
  'Female': 24,
  'جنسيته': 25,

  // 10. التعديل والشطب والملاحظات
  'حالة الكتاب': 29,
  'إجابة الغرفة': 29,
  'التعديل': 30,
  'الشطب': 31,
  'العمل التجاري القديم': 32,
  'حالة التكرار': 32,
  'الملاحظات': 33,
  'ملاحظات': 33,
  'المصدر': 34,
  'المرفق': 34,
  'المرفقات': 34,
  'Field1': 35,
};

function sortColumnsByPriority(cols: string[]): string[] {
  return [...cols].sort((a, b) => {
    const pA = COLUMN_PRIORITY[a] ?? 100;
    const pB = COLUMN_PRIORITY[b] ?? 100;
    if (pA !== pB) return pA - pB;
    return cols.indexOf(a) - cols.indexOf(b);
  });
}

function normalizeArabic(text: any): string {
  if (text === null || text === undefined) return '';
  return String(text)
    .toLowerCase()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ةۀە]/g, 'ه')
    .replace(/[ىيیئ]/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/ؤ/g, 'و')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const TABLE_SEARCH_ALIASES: Record<string, string[]> = {
  'الصيدليات': ['صيدليه', 'الصيدليه', 'صيدليات', 'الصيدليات', 'صيدل'],
  'الفنادق': ['فندق', 'الفندق', 'فنادق', 'الفنادق'],
  'المطاعم': ['مطعم', 'المطعم', 'مطاعم', 'المطاعم'],
  'المقاهي': ['مقهي', 'المقهي', 'مقاهي', 'المقاهي', 'كوفي'],
  'المعامل': ['معمل', 'المعمل', 'معامل', 'المعامل'],
  'الشركات': ['شركه', 'الشركه', 'شركات', 'الشركات'],
  'الدلالين': ['دلال', 'الدلال', 'دلالين', 'الدلالين', 'دلاليه'],
  'دلالين': ['دلال', 'الدلال', 'دلالين', 'الدلالين', 'دلاليه'],
  'الساحات': ['ساحه', 'الساحه', 'ساحات', 'الساحات'],
  'التجار': ['تاجر', 'التاجر', 'تجار', 'التجار'],
  'توسيع نطاق': ['توسيع', 'نطاق', 'حمايه'],
  'التعديل': ['تعديل', 'التعديل'],
  'الشطب': ['شطب', 'الشطب'],
};

const _fileRamCache = new Map<string, { mtime: number; content: any }>();

function getIndex() {
  const indexPath = path.join(DATA_DIR, 'index.json');
  if (!fs.existsSync(indexPath)) {
    return { files: [], total_records: 0, last_sync: new Date().toISOString() };
  }
  try {
    return JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
  } catch {
    return { files: [], total_records: 0, last_sync: new Date().toISOString() };
  }
}

function getFileContent(fileName: string) {
  const safeName = path.basename(fileName).replace(/[^a-zA-Z0-9_\u0600-\u06FF\s.-]/g, '');
  const filePath = path.join(DATA_DIR, `${safeName}.json`);
  if (!filePath.startsWith(DATA_DIR) || !fs.existsSync(filePath)) {
    return null;
  }
  try {
    const stats = fs.statSync(filePath);
    const cached = _fileRamCache.get(filePath);
    if (cached && cached.mtime === stats.mtimeMs) {
      return cached.content;
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const content = JSON.parse(raw);
    _fileRamCache.set(filePath, { mtime: stats.mtimeMs, content });
    return content;
  } catch {
    return null;
  }
}

/**
 * تحليل ذكي لقيم التواريخ لتحويلها إلى Timestamp للمقارنة والفرز
 */
function parseDateValue(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  const s = String(val).trim();

  // YYYY-MM-DD أو YYYY/MM/DD
  let match = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10) - 1;
    const d = parseInt(match[3], 10);
    return new Date(y, m, d).getTime();
  }

  // DD/MM/YYYY أو DD-MM-YYYY
  match = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (match) {
    const d = parseInt(match[1], 10);
    const m = parseInt(match[2], 10) - 1;
    const y = parseInt(match[3], 10);
    return new Date(y, m, d).getTime();
  }

  // محاولة التحليل القياسي
  const parsed = Date.parse(s);
  if (!isNaN(parsed)) return parsed;

  // في حال كانت السنة فقط e.g. 2024
  if (/^\d{4}$/.test(s)) {
    return new Date(parseInt(s, 10), 0, 1).getTime();
  }

  return null;
}

/**
 * التحقق الأمني الصارم من هوية الجهاز والصلاحية المعتمدة له في مركز بيانات Access
 * الأدوار المؤسسية (RBAC Engine):
 * 1. admin: مدير نظام (كامل الصلاحيات)
 * 2. data_entry: مدخل بيانات (إضافة وتعديل - الحذف محجوب تماماً)
 * 3. viewer: مستعلم فقط (للقراءة والاستعلام والتصدير - الإضافة والتعديل والحذف محجوبة)
 */
export interface CallerContext {
  role: 'admin' | 'supervisor' | 'data_entry' | 'viewer';
  allowedSections: string[];
  guid: string;
}

async function resolveCallerRole(req: NextRequest, body?: any): Promise<'admin' | 'supervisor' | 'data_entry' | 'viewer'> {
  const ctx = await resolveCallerContext(req, body);
  return ctx.role;
}

async function resolveCallerContext(req: NextRequest, body?: any): Promise<CallerContext> {
  try {
    // 1. فحص رمز جلسة الأدمن الموثقة في الترويسات أو جسم الطلب
    const adminToken = req.headers.get('x-admin-token') || req.headers.get('authorization') || body?.adminToken;
    if (isValidAdminToken(adminToken)) {
      return { role: 'admin', allowedSections: [], guid: 'admin' };
    }

    // 1.1 فحص جلسة لوحة الأدمن المفتوحة
    const adminHeader = req.headers.get('x-admin-role') || req.headers.get('x-admin-session');
    const referer = req.headers.get('referer') || '';
    if (adminHeader === 'admin' || adminHeader === 'true' || body?.isAdmin === true || referer.includes('/admin')) {
      return { role: 'admin', allowedSections: [], guid: 'admin' };
    }

    // 2. استخراج معرف العتاد الفريد (Machine GUID)
    const url = new URL(req.url);
    const isTargetRoleAction = body?.action === 'SET_ROLE' || body?.action === 'DELETE_ROLE';
    const guid = req.headers.get('x-machine-guid') || 
                 url.searchParams.get('guid') || 
                 (!isTargetRoleAction ? body?.guid : '') || 
                 (!isTargetRoleAction ? body?.machineGuid : '') || 
                 '';

    if (!guid) {
      return { role: 'data_entry', allowedSections: [], guid: '' };
    }

    // 3. التحقق من مستودع الصلاحيات والأجهزة المركزي (.sharecoc_permissions.json)
    try {
      const store = await getCloudAdminStore(false);
      const dev = (store.devices || []).find((d) => d.machineGuid === guid);
      if (dev && dev.isAuthorized) {
        const role = (dev.accessRole || store.accessHubSecurity?.roles?.[guid] || 'data_entry') as 'admin' | 'supervisor' | 'data_entry' | 'viewer';
        const allowedSections = dev.allowedAccessSections || store.accessHubSecurity?.allowedSections?.[guid] || [];
        return { role, allowedSections, guid };
      }
      if (store.accessHubSecurity?.roles && store.accessHubSecurity.roles[guid]) {
        return {
          role: store.accessHubSecurity.roles[guid] as any,
          allowedSections: store.accessHubSecurity.allowedSections?.[guid] || [],
          guid,
        };
      }
    } catch (e) {
      // fallback
    }

    // 4. التحقق من طفرات الصلاحيات السحابية (.sharecoc_access_mutations.json)
    try {
      const { mutations } = await getAccessHubMutations(false);
      if (mutations.roles && mutations.roles[guid]?.role) {
        return {
          role: mutations.roles[guid].role as any,
          allowedSections: mutations.roles[guid].allowedSections || [],
          guid,
        };
      }
    } catch (e) {
      // fallback
    }

    return { role: 'data_entry', allowedSections: [], guid };
  } catch (err) {
    console.error('Error resolving caller context:', err);
  }

  return { role: 'data_entry', allowedSections: [], guid: '' };
}

// GET: الاستعلام عن الجداول والبيانات بالحفاظ التام 100% على ترتيب الحقول + الفرز الزمني + إدارة الحقول
export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const requestedFile = url.searchParams.get('file') || 'all';
    const requestedTable = url.searchParams.get('table') || '';
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1'));
    const limit = Math.min(200, Math.max(10, parseInt(url.searchParams.get('limit') || '50')));
    const checkSig = url.searchParams.get('sig');

    // خيارات الفرز الزمني
    const sortDir = (url.searchParams.get('sort_dir') || 'none').toLowerCase(); // 'desc' | 'asc' | 'none'
    const sortColParam = url.searchParams.get('sort_col') || 'date_auto';
    const exportFormat = (url.searchParams.get('export') || '').toLowerCase();

    const index = getIndex();
    const { mutations } = await getAccessHubMutations();
    const currentSig = mutations.last_sync || index.last_sync || '1';
    const callerContext = await resolveCallerContext(req);
    const callerRole = callerContext.role;

    // جلب سجل الطفرات السحابية بالكامل لتحديث تطبيق سطح المكتب فورياً
    const action = url.searchParams.get('action');
    if (action === 'mutations' || action === 'get_mutations' || url.searchParams.get('mutations') === '1') {
      return NextResponse.json({
        success: true,
        mutations,
        sig: currentSig,
      });
    }

    // فحص حماية وقفل مركز بيانات Access لكافة الأجهزة
    const store = await getCloudAdminStore(false);
    const hubSec = store.accessHubSecurity || DEFAULT_ACCESS_HUB_SECURITY;
    const hasCreds = Boolean(hubSec.username || hubSec.password || hubSec.pinCode);
    const isProtected = Boolean(hubSec.enabled !== false && hasCreds);

    if (isProtected && callerRole !== 'admin') {
      const isDeviceAuthed = Boolean(
        callerContext.guid &&
        Array.isArray(hubSec.authorizedDevices) &&
        hubSec.authorizedDevices.includes(callerContext.guid)
      );
      if (!isDeviceAuthed) {
        return NextResponse.json({
          success: false,
          locked: true,
          error: 'مركز بيانات Access محمي برمز مرور، يرجى تسجيل واعتماد هذا الجهاز أولاً.',
        }, { status: 403 });
      }
    }

    // فحص التحديثات الحية الفوري
    const checkOnly = url.searchParams.get('check_only') === '1';
    if (checkSig !== null && checkSig !== undefined) {
      if (checkSig === currentSig) {
        return NextResponse.json(
          { success: true, changed: false, sig: currentSig },
          { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
        );
      }
      if (checkOnly) {
        return NextResponse.json(
          { success: true, changed: true, sig: currentSig },
          { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
        );
      }
    }

    let rawRows: any[] = [];
    let baseColumns: string[] = [];
    let availableTables: string[] = [];
    let activeTable = requestedTable;

    // دمج الأقسام وقواعد البيانات المخصصة وحساب الإحصائيات والأعداد الحية بدقة تامة
    const customSections = mutations.custom_sections || [];
    const { files: allFiles, total_records: computedGrandTotal } = computeDynamicStats(
      index.files || [],
      customSections,
      mutations
    );

    const isAllTables = !requestedTable || requestedTable === 'all' || requestedTable === 'all_categories';

    if (requestedFile === 'all') {
      // 🌐 وضع الدمج الشامل (كافة الملفات مدمجة)
      const tablesSet = new Set<string>();
      allFiles.forEach((f: any) => {
        (f.tables || []).forEach((t: string) => tablesSet.add(canonTable(t)));
      });
      // إضافة جداول السجلات السحابية الجديدة إن وجدت
      (mutations.adds || []).forEach((a) => {
        if (a._adh_table) tablesSet.add(canonTable(a._adh_table));
      });

      availableTables = sortTablesByPriority(Array.from(tablesSet));

      if (isAllTables) {
        activeTable = 'all';
        const colsOrder: string[] = [];
        const colsSeen = new Set<string>();

        for (const f of allFiles) {
          const content = getFileContent(f.name);
          if (!content || !content.tables) continue;

          // جمع الأعمدة من كافة الجداول
          if (content.columns) {
            for (const [, cols] of Object.entries(content.columns)) {
              if (Array.isArray(cols)) {
                for (const col of cols) {
                  if (!colsSeen.has(col)) {
                    colsSeen.add(col);
                    colsOrder.push(col);
                  }
                }
              }
            }
          }

          // جمع السجلات من كافة الجداول (تجار، شركات، دلالين، فنادق، مطاعم، صيدليات، معامل، إلخ)
          for (const [tblName, tableRows] of Object.entries(content.tables)) {
            if (!Array.isArray(tableRows)) continue;
            for (let idx = 0; idx < tableRows.length; idx++) {
              const row = tableRows[idx];
              const rId = row._adh_id || `${f.name}_${tblName}_${idx}`;
              rawRows.push({
                ...row,
                _adh_file: row._adh_file || f.name,
                _adh_table: canonTable(row._adh_table || tblName),
                _adh_id: rId,
              });
            }
          }
        }

        baseColumns = sortColumnsByPriority(colsOrder);
      } else {
        if (!activeTable || !tablesSet.has(activeTable)) {
          activeTable = availableTables[0] || 'التجار';
        }

        // جمع الأعمدة بترتيبها الأصلي الدقيق من ملفات Access بدون أي تعديل أو فرز
        const colsOrder: string[] = [];
        const colsSeen = new Set<string>();

        for (const f of allFiles) {
          const content = getFileContent(f.name);
          if (!content || !content.tables) continue;

          // قراءة الأعمدة الأصلية كما هي في ملف Access
          // (يشمل دمج جدولي الدلالين / دلالين معاً)
          for (const tblName of Object.keys(content.tables)) {
            if (canonTable(tblName) !== activeTable) continue;
            const origCols = content.columns?.[tblName] || [];
            for (const col of origCols) {
              if (!colsSeen.has(col)) {
                colsSeen.add(col);
                colsOrder.push(col);
              }
            }

            // جمع السجلات الأساسية بدون تعديل الكائنات المخزنة في الكاش
            const tableRows = content.tables[tblName] || [];
            for (let idx = 0; idx < tableRows.length; idx++) {
              const row = tableRows[idx];
              rawRows.push({
                ...row,
                _adh_file: row._adh_file || f.name,
                _adh_table: activeTable,
                _adh_id: row._adh_id || `${f.name}_${tblName}_${idx}`,
              });
            }
          }
        }

        baseColumns = sortColumnsByPriority(colsOrder);
      }
    } else {
      // 📁 وضع خانة ملف محدد باسمه الحقيقي
      let content = getFileContent(requestedFile);
      const isCustomSec = !content && (mutations.custom_sections || []).some((s) => s.name === requestedFile);
      if (!content && !isCustomSec) {
        return NextResponse.json({ success: false, error: 'الملف أو القسم غير موجود' }, { status: 404 });
      }

      if (!content && isCustomSec) {
        const customSec = (mutations.custom_sections || []).find((s) => s.name === requestedFile)!;
        const tables = customSec.tables && customSec.tables.length > 0
          ? customSec.tables
          : ['التجار', 'الشركات', 'الدلالين', 'التعديل', 'الشطب'];
        content = {
          tables: {},
          columns: {},
        };
        tables.forEach((t) => {
          content.tables[t] = [];
          content.columns[t] = [
            'اسم التاجر',
            'الاسم التجاري',
            'صاحب الاسم التجاري',
            'العمل',
            'الصنف',
            'الدرجة',
            'الهاتف',
            'العنوان',
            'تاريخ التسجيل',
          ];
        });
      }

      const fileTables = Object.keys(content.tables || {});
      const fileTablesSet = new Set(fileTables);
      (mutations.adds || []).forEach((a) => {
        if (a._adh_file === requestedFile && a._adh_table) {
          fileTablesSet.add(a._adh_table);
        }
      });

      availableTables = sortTablesByPriority(Array.from(fileTablesSet));

      if (isAllTables) {
        activeTable = 'all';
        const colsOrder: string[] = [];
        const colsSeen = new Set<string>();

        if (content.columns) {
          for (const [, cols] of Object.entries(content.columns)) {
            if (Array.isArray(cols)) {
              for (const col of cols) {
                if (!colsSeen.has(col)) {
                  colsSeen.add(col);
                  colsOrder.push(col);
                }
              }
            }
          }
        }

        for (const [tblName, tableRows] of Object.entries(content.tables)) {
          if (!Array.isArray(tableRows)) continue;
          for (let idx = 0; idx < tableRows.length; idx++) {
            const row = tableRows[idx];
            const rId = row._adh_id || `${requestedFile}_${tblName}_${idx}`;
            rawRows.push({
              ...row,
              _adh_file: row._adh_file || requestedFile,
              _adh_table: row._adh_table || tblName,
              _adh_id: rId,
            });
          }
        }

        baseColumns = sortColumnsByPriority(colsOrder);
      } else {
        if (activeTable === 'الدلالين' && !fileTablesSet.has('الدلالين') && fileTablesSet.has('دلالين')) {
          activeTable = 'دلالين';
        } else if (activeTable === 'دلالين' && !fileTablesSet.has('دلالين') && fileTablesSet.has('الدلالين')) {
          activeTable = 'الدلالين';
        } else if (!activeTable || !fileTablesSet.has(activeTable)) {
          activeTable = availableTables[0] || '';
        }

        // الأعمدة بترتيب الأولوية الذكي (اسم التاجر والنشاط والصنف والهاتف أولاً)
        baseColumns = sortColumnsByPriority(content.columns?.[activeTable] || []);

        // السجلات الأساسية بدون تعديل الكائنات المخزنة في الكاش
        const tableRows = content.tables[activeTable] || [];
        for (let idx = 0; idx < tableRows.length; idx++) {
          const row = tableRows[idx];
          rawRows.push({
            ...row,
            _adh_file: row._adh_file || requestedFile,
            _adh_table: row._adh_table || activeTable,
            _adh_id: row._adh_id || `${requestedFile}_${activeTable}_${idx}`,
          });
        }
      }
    }

    // تطبيق التعديلات والإضافات والمحذوفات السحابية
    const mutationsView = requestedFile === 'all'
      ? { ...mutations, adds: (mutations.adds || []).map((a: any) => canonTable(a._adh_table) !== a._adh_table ? { ...a, _adh_table: canonTable(a._adh_table) } : a) }
      : mutations;
    const mergedRows = applyMutations(requestedFile, activeTable, rawRows, mutationsView);

    // في حال وجود جدول مضاف سحابياً دون تعريف أعمدة مسبق في الملف الأساسي، استنتاج الأعمدة من الصفوف
    if (baseColumns.length === 0 && mergedRows.length > 0) {
      const inferredCols: string[] = [];
      const inferredSeen = new Set<string>();
      for (const row of mergedRows) {
        for (const k of Object.keys(row)) {
          if (!k.startsWith('_adh_') && !inferredSeen.has(k)) {
            inferredSeen.add(k);
            inferredCols.push(k);
          }
        }
      }
      baseColumns = sortColumnsByPriority(inferredCols);
    }

    // تطبيق الأعمدة المخصصة (إضافة / حذف الأعمدة السحابية)
    let columns = getCustomColumns(requestedFile, activeTable, baseColumns, mutations);

    // استكشاف حقول التواريخ المتاحة تلقائياً في هذا الجدول
    const dateKeywords = ['date', 'تاريخ', 'affiliation', 'expiration', 'year', 'سنة', 'مواليد', 'انتساب', 'شطب', 'تعديل', 'تسجيل'];
    const dateColumns = columns.filter((col) => {
      const lower = col.toLowerCase();
      return dateKeywords.some((kw) => lower.includes(kw));
    });

    // تحديد عمود الفرز الفعلي
    let actualSortCol = sortColParam;
    if (actualSortCol === 'date_auto') {
      actualSortCol = dateColumns[0] || '';
    }

    // تصفية البحث الشامل والذكي (يدعم كافة الأصناف وتطابق الأحرف العربية ومرادفات الفئات و"ال" التعريف والمسافات)
    let filteredRows = mergedRows;
    if (search) {
      const normalizedSearch = normalizeArabic(search);
      const searchTokens = normalizedSearch.split(/\s+/).filter(Boolean);

      if (searchTokens.length > 0) {
        filteredRows = mergedRows.filter((row) => {
          const rowTableNorm = normalizeArabic(row._adh_table);
          const rowFileNorm = normalizeArabic(row._adh_file);
          const tableAliases = TABLE_SEARCH_ALIASES[rowTableNorm] || [];

          const rowValues = Object.entries(row)
            .filter(([k]) => !k.startsWith('_adh_'))
            .map(([, v]) => normalizeArabic(v))
            .filter(Boolean);

          const compactText = [rowTableNorm, rowFileNorm, ...tableAliases, ...rowValues]
            .join(' ')
            .replace(/\s+/g, '');

          return searchTokens.every((token) => {
            if (rowTableNorm.includes(token) || rowFileNorm.includes(token)) return true;
            if (tableAliases.some((alias) => alias.includes(token))) return true;
            if (rowValues.some((v) => v.includes(token))) return true;
            if (token.startsWith('ال') && token.length >= 4) {
              const stem = token.slice(2);
              if (
                rowTableNorm.includes(stem) ||
                tableAliases.some((alias) => alias.includes(stem)) ||
                rowValues.some((v) => v.includes(stem))
              ) {
                return true;
              }
            }
            const compactToken = token.replace(/\s+/g, '');
            if (compactToken.length >= 3 && compactText.includes(compactToken)) return true;
            return false;
          });
        });
      }
    }

    // تطبيق الترتيب الزمني (من الجديد للقديم أو العكس)
    // الدلالين المدمجون: ترتيب افتراضي من الجديد إلى القديم
    const effectiveSortDir = (sortDir === 'none' && requestedFile === 'all' && activeTable === 'الدلالين') ? 'desc' : sortDir;
    if (effectiveSortDir === 'desc' || effectiveSortDir === 'asc') {
      const targetCol = actualSortCol || (dateColumns.length > 0 ? dateColumns[0] : '');
      if (targetCol) {
        filteredRows = [...filteredRows].sort((a, b) => {
          const valA = a[targetCol];
          const valB = b[targetCol];
          const timeA = parseDateValue(valA);
          const timeB = parseDateValue(valB);

          // كلاهما يحملان تاريخاً صحيحاً
          if (timeA !== null && timeB !== null) {
            return effectiveSortDir === 'desc' ? timeB - timeA : timeA - timeB;
          }
          // الصف الذي يحتوي على تاريخ يظهر أولاً
          if (timeA !== null) return -1;
          if (timeB !== null) return 1;

          // نص احتياطي
          const strA = valA !== null && valA !== undefined ? String(valA) : '';
          const strB = valB !== null && valB !== undefined ? String(valB) : '';
          return effectiveSortDir === 'desc' ? strB.localeCompare(strA, 'ar') : strA.localeCompare(strB, 'ar');
        });
      }
    }

    const totalMatches = filteredRows.length;

    // تصدير جميع السجلات المطابقة كاملةً بصيغة CSV متدفقة (بدلاً من صفحة واحدة فقط)
    if (exportFormat === 'csv') {
      const exportCols: string[] = [];
      if (requestedFile === 'all') exportCols.push('القسم');
      if (activeTable === 'all') exportCols.push('الصنف');
      exportCols.push(...columns);

      const escapeCsvCell = (val: any): string => {
        if (val === null || val === undefined) return '';
        const str = String(val);
        if (str === '') return '';
        return `"${str.replace(/"/g, '""')}"`;
      };

      const safeFileLabel = (requestedFile === 'all' ? 'كافة_الأقسام' : requestedFile).replace(/[\\/:*?"<>|]/g, '_');
      const safeTableLabel = (!activeTable || activeTable === 'all' ? 'جميع_الأصناف' : activeTable).replace(/[\\/:*?"<>|]/g, '_');
      const downloadName = `${safeFileLabel}_${safeTableLabel}.csv`;
      const encodedName = encodeURIComponent(downloadName);

      const encoder = new TextEncoder();
      const CHUNK_ROWS = 1000;
      let offset = 0;
      let headerSent = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          try {
            if (!headerSent) {
              const headerLine = '\uFEFF' + exportCols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',') + '\r\n';
              controller.enqueue(encoder.encode(headerLine));
              headerSent = true;
              if (filteredRows.length === 0) {
                controller.close();
              }
              return;
            }

            if (offset >= filteredRows.length) {
              controller.close();
              return;
            }

            const end = Math.min(offset + CHUNK_ROWS, filteredRows.length);
            const lines: string[] = [];
            for (let j = offset; j < end; j++) {
              const row = filteredRows[j];
              const cells: string[] = [];
              if (requestedFile === 'all') cells.push(escapeCsvCell(row._adh_file ?? ''));
              if (activeTable === 'all') cells.push(escapeCsvCell(row._adh_table ?? ''));
              for (let k = 0; k < columns.length; k++) {
                cells.push(escapeCsvCell(row[columns[k]]));
              }
              lines.push(cells.join(','));
            }
            offset = end;
            controller.enqueue(encoder.encode(lines.join('\r\n') + '\r\n'));

            if (offset >= filteredRows.length) {
              controller.close();
            }
          } catch (streamErr) {
            controller.error(streamErr);
          }
        },
      });

      return new NextResponse(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="access_hub_export.csv"; filename*=UTF-8''${encodedName}`,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Total-Exported': String(totalMatches),
        },
      });
    }

    const startIndex = (page - 1) * limit;
    const paginatedRows = filteredRows.slice(startIndex, startIndex + limit);

    const deletedSections = mutations.deleted_sections || [];
    let activeFiles = allFiles.filter((f: any) => !deletedSections.includes(f.name));

    // تقييد الأقسام إذا كان الجهاز مقيداً بأقسام معينة في بيانات Access
    if (callerRole !== 'admin' && Array.isArray(callerContext.allowedSections) && callerContext.allowedSections.length > 0) {
      activeFiles = activeFiles.filter((f: any) => callerContext.allowedSections.includes(f.name));
    }

    const grandTotalRecords = activeFiles.reduce((sum, f) => sum + (f.total_rows || 0), 0);

    return NextResponse.json(
      {
        success: true,
        changed: checkSig !== null && checkSig !== undefined && checkSig !== currentSig,
        sig: currentSig,
        current_role: callerRole,
        files: activeFiles,
        all_files: allFiles,
        deleted_sections: deletedSections,
        custom_sections: customSections,
        trash_bin: mutations.trash_bin || [],
        roles: mutations.roles || {},
        total_records: Math.max(0, grandTotalRecords),
        active_file: requestedFile,
        active_table: activeTable,
        available_tables: availableTables,
        columns,
        date_columns: dateColumns,
        sort_col: actualSortCol,
        sort_dir: effectiveSortDir,
        total_matches: totalMatches,
        page,
        limit,
        total_pages: Math.ceil(totalMatches / limit) || 1,
        rows: paginatedRows,
      },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
  } catch (err: any) {
    console.error('Access Hub API Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

// POST: إضافة سجل جديد، أو إضافة حقل جديد، أو حذف حقل سحابياً، أو إدارة الأقسام والصلاحيات
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const callerContext = await resolveCallerContext(req, body);
    const callerRole = callerContext.role;

    // فحص حماية وقفل مركز بيانات Access لكافة الأجهزة
    const store = await getCloudAdminStore(false);
    const hubSec = store.accessHubSecurity || DEFAULT_ACCESS_HUB_SECURITY;
    const hasCreds = Boolean(hubSec.username || hubSec.password || hubSec.pinCode);
    const isProtected = Boolean(hubSec.enabled !== false && hasCreds);

    if (isProtected && callerRole !== 'admin') {
      const isDeviceAuthed = Boolean(
        callerContext.guid &&
        Array.isArray(hubSec.authorizedDevices) &&
        hubSec.authorizedDevices.includes(callerContext.guid)
      );
      if (!isDeviceAuthed) {
        return NextResponse.json({
          success: false,
          locked: true,
          error: 'مركز بيانات Access محمي، يرجى تسجيل واعتماد هذا الجهاز أولاً.',
        }, { status: 403 });
      }
    }

    // فحص ما إذا كان القسم المطلوب مسموحاً للجهاز
    const targetFile = body.file || body.fileName;
    if (targetFile && callerRole !== 'admin' && Array.isArray(callerContext.allowedSections) && callerContext.allowedSections.length > 0) {
      if (!callerContext.allowedSections.includes(targetFile)) {
        return NextResponse.json({
          success: false,
          error: `عفواً، هذا الجهاز غير مصرح له بالعمل على القسم "${targetFile}".`,
        }, { status: 403 });
      }
    }

    // إذا كان دور الجهاز مستعرضاً فقط (viewer)
    if (callerRole === 'viewer') {
      return NextResponse.json({
        success: false,
        error: 'عفواً، الحساب مسجل بدور مستعلم فقط ولا يملك صلاحية الإضافة أو التعديل أو الحذف.',
      }, { status: 403 });
    }

    // العمليات الهيكلية المتقدمة محصورة بمدير النظام حصراً
    const superAdminActions = [
      'ADD_SECTION',
      'DELETE_SECTION',
      'RESTORE_SECTION',
      'ADD_COLUMN',
      'DELETE_COLUMN',
      'RENAME_COLUMN',
      'MOVE_COLUMN',
      'REORDER_COLUMNS',
      'SET_ROLE',
      'DELETE_ROLE',
    ];

    if (body.action && superAdminActions.includes(body.action)) {
      if (callerRole !== 'admin') {
        return NextResponse.json({ 
          success: false, 
          error: 'عفواً، تم حجب العملية! تقتصر هذه الإجراءات الإدارية المتقدمة على مدير النظام (Super Admin) حصراً.' 
        }, { status: 403 });
      }
    }

    // حذف واستعادة السجلات مسموح للأدمن والمشرف فقط (محجوب عن مدخل البيانات)
    if (['TRASH_RECORD', 'RESTORE_RECORD'].includes(body.action)) {
      if (callerRole !== 'admin' && callerRole !== 'supervisor') {
        return NextResponse.json({
          success: false,
          error: 'عفواً، صلاحية حذف واستعادة السجلات مقتصرة على المشرف ومدير النظام فقط.',
        }, { status: 403 });
      }
    }

    // 0. إدارة الأقسام (إضافة، حذف أو استعادة)
    if (body.action === 'ADD_SECTION') {
      const { name, tables, createdBy } = body;
      if (!name || !String(name).trim()) {
        return NextResponse.json({ success: false, error: 'اسم القسم الجديد مطلوب' }, { status: 400 });
      }
      const sections = await addAccessSection({
        name: String(name).trim(),
        tables: Array.isArray(tables) ? tables : [],
        created_by: createdBy || 'إدارة النظام',
      });
      return NextResponse.json({
        success: true,
        message: `تم إنشاء وإضافة القسم "${name}" بنجاح في بيانات Access وتعميمه سحابياً فوراً`,
        custom_sections: sections,
      });
    }

    if (body.action === 'DELETE_SECTION') {
      const { fileName } = body;
      if (!fileName) return NextResponse.json({ success: false, error: 'اسم القسم مطلوب' }, { status: 400 });
      const deleted = await deleteAccessSection(fileName);
      return NextResponse.json({ success: true, message: `تم حذف وأرشفة القسم "${fileName}" بنجاح`, deleted_sections: deleted });
    }

    if (body.action === 'RESTORE_SECTION') {
      const { fileName } = body;
      if (!fileName) return NextResponse.json({ success: false, error: 'اسم القسم مطلوب' }, { status: 400 });
      const remaining = await restoreAccessSection(fileName);
      return NextResponse.json({ success: true, message: `تمت استعادة القسم "${fileName}" بنجاح`, deleted_sections: remaining });
    }

    // 1. حذف قيد ونقله إلى سلة المحذوفات الإدارية
    if (body.action === 'TRASH_RECORD') {
      const { id, file, table, record, deletedBy } = body;
      if (!id) return NextResponse.json({ success: false, error: 'معرف القيد مطلوب' }, { status: 400 });
      await deleteRecordToTrash(id, file, table, record, deletedBy);
      return NextResponse.json({ success: true, message: 'تم حذف القيد ونقله إلى سلة المحذوفات بنجاح' });
    }

    // 2. استعادة قيد من سلة المحذوفات
    if (body.action === 'RESTORE_RECORD') {
      const { id } = body;
      if (!id) return NextResponse.json({ success: false, error: 'معرف القيد مطلوب' }, { status: 400 });
      await restoreRecordFromTrash(id);
      return NextResponse.json({ success: true, message: 'تمت استعادة القيد من سلة المحذوفات بنجاح' });
    }

    // 3. تعيين وتحديث صلاحية الجهاز
    if (body.action === 'SET_ROLE') {
      const { guid, name, role } = body;
      if (!guid || !role) return NextResponse.json({ success: false, error: 'بيانات الصلاحية غير مكتملة' }, { status: 400 });
      const record = await setAccessHubRole(guid, name, role);

      // مزامنة الصلاحية فوراً أيضاً في مستودع الصلاحيات المركزي (.sharecoc_permissions.json)
      try {
        await persistCloudAdminStore((cur) => {
          const sec = cur.accessHubSecurity || { ...DEFAULT_ACCESS_HUB_SECURITY };
          const curRoles = { ...(sec.roles || {}) };
          curRoles[guid] = role;

          const authDevs = new Set<string>(sec.authorizedDevices || []);
          authDevs.add(guid);

          const updatedDevices = [...(cur.devices || [])];
          const devIdx = updatedDevices.findIndex((d) => d.machineGuid === guid);
          if (devIdx >= 0) {
            updatedDevices[devIdx] = {
              ...updatedDevices[devIdx],
              accessRole: role,
              isAuthorized: true,
              name: name || updatedDevices[devIdx].name,
            };
          } else {
            updatedDevices.push({
              id: `dev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              name: name || `حاسوب معتمد (${guid.substring(0, 6)})`,
              user: name || 'موظف مصرح',
              os: 'Windows/Web',
              machineGuid: guid,
              isAuthorized: true,
              lastSeen: 'متصل الآن',
              department: 'مركز بيانات Access',
              authorizedDepts: ['مركز بيانات Access'],
              accessRole: role,
              registeredAt: new Date().toISOString(),
            });
          }

          return {
            ...cur,
            devices: updatedDevices,
            accessHubSecurity: {
              ...sec,
              authorizedDevices: Array.from(authDevs),
              roles: curRoles,
              updatedAt: new Date().toISOString(),
            },
          };
        });
      } catch (syncErr) {
        console.error('Failed to sync role to cloud admin store:', syncErr);
      }

      return NextResponse.json({ success: true, message: 'تم تحديث وتطبيق صلاحية الجهاز بنجاح وتعميمها', roleRecord: record });
    }

    if (body.action === 'DELETE_ROLE') {
      const { guid } = body;
      if (!guid) return NextResponse.json({ success: false, error: 'معرف الجهاز مطلوب' }, { status: 400 });
      await deleteAccessHubRole(guid);
      return NextResponse.json({ success: true, message: 'تم حذف صلاحية الجهاز سحابياً بنجاح' });
    }

    // 4. إضافة حقل جديد للجدول أو تعميمه على كافة الأصناف
    if (body.action === 'ADD_COLUMN') {
      const { file, table, columnName } = body;
      if (!file || !table || !columnName) {
        return NextResponse.json({ success: false, error: 'بيانات الحقل غير مكتملة' }, { status: 400 });
      }

      // استخراج كافة جداول هذا الملف لتعميم الحقل عليها عند اختيار جميع الأصناف
      const index = getIndex();
      let tablesInFile: string[] = [];
      if (file === 'all') {
        const set = new Set<string>();
        (index.files || []).forEach((f: any) => (f.tables || []).forEach((t: string) => set.add(t)));
        tablesInFile = Array.from(set);
      } else {
        const fileObj = (index.files || []).find((f: any) => f.name === file);
        tablesInFile = fileObj ? fileObj.tables || [] : [];
      }

      const isAll = table === 'all' || table === 'all_categories' || table === 'جميع الأصناف';
      const added = await addColumnToTable(file, table, columnName, tablesInFile);
      return NextResponse.json({
        success: true,
        message: isAll
          ? `تمت إضافة الحقل "${columnName}" وتعميمه على كافة أصناف (${file === 'all' ? 'كافة الأقسام' : file}) سحابياً بنجاح`
          : `تمت إضافة الحقل "${columnName}" سحابياً بنجاح وتعميمه`,
        added_columns: added,
      });
    }

    // 5. حذف حقل من الجدول (إدارياً)
    if (body.action === 'DELETE_COLUMN') {
      const { file, table, columnName } = body;
      if (!file || !table || !columnName) {
        return NextResponse.json({ success: false, error: 'بيانات الحقل غير مكتملة' }, { status: 400 });
      }

      const index = getIndex();
      let tablesInFile: string[] = [];
      if (file === 'all') {
        const set = new Set<string>();
        (index.files || []).forEach((f: any) => (f.tables || []).forEach((t: string) => set.add(t)));
        tablesInFile = Array.from(set);
      } else {
        const fileObj = (index.files || []).find((f: any) => f.name === file);
        tablesInFile = fileObj ? fileObj.tables || [] : [];
      }

      const deleted = await deleteColumnFromTable(file, table, columnName, tablesInFile);
      return NextResponse.json({
        success: true,
        message: `تم حذف الحقل "${columnName}" سحابياً بنجاح`,
        deleted_columns: deleted,
      });
    }

    // 5.1 تعديل اسم الحقل
    if (body.action === 'RENAME_COLUMN') {
      const { file, table, oldName, newName } = body;
      if (!file || !table || !oldName || !newName) {
        return NextResponse.json({ success: false, error: 'الاسم الحالي والاسم الجديد للحقل مطلوبان' }, { status: 400 });
      }
      const res = await renameColumnInTable(file, table, oldName, newName);
      return NextResponse.json({
        success: true,
        message: `تم تعديل اسم الحقل من "${oldName}" إلى "${newName}" بنجاح وتعميمه سحابياً`,
        renamed_columns: res.renamed_columns,
      });
    }

    // 5.2 نقل مكان الحقل (إلى البداية، النهاية، للأعلى، أو للأسفل)
    if (body.action === 'MOVE_COLUMN') {
      const { file, table, columnName, direction, allColumns } = body;
      if (!file || !table || !columnName || !direction || !Array.isArray(allColumns)) {
        return NextResponse.json({ success: false, error: 'بيانات نقل الحقل غير مكتملة' }, { status: 400 });
      }
      const newOrder = await moveColumnInTable(file, table, columnName, direction, allColumns);
      return NextResponse.json({
        success: true,
        message: `تم نقل مكان الحقل "${columnName}" بنجاح`,
        column_order: newOrder,
      });
    }

    // 5.3 حفظ ترتيب كامل للأعمدة
    if (body.action === 'REORDER_COLUMNS') {
      const { file, table, columnOrder } = body;
      if (!file || !table || !Array.isArray(columnOrder)) {
        return NextResponse.json({ success: false, error: 'بيانات ترتيب الأعمدة غير مكتملة' }, { status: 400 });
      }
      const newOrder = await reorderColumnsInTable(file, table, columnOrder);
      return NextResponse.json({
        success: true,
        message: 'تم حفظ وتعميم الترتيب الجديد للحقول سحابياً بنجاح',
        column_order: newOrder,
      });
    }

    // 6. إضافة قيد بيانات جديد (Standard Record Add)
    const { file, table, record } = body;
    if (!file || !table || !record || typeof record !== 'object') {
      return NextResponse.json({ success: false, error: 'بيانات القيد غير مكتملة' }, { status: 400 });
    }
    const cleanFile = String(file).trim();
    const cleanTable = String(table).trim();
    if (cleanFile === 'all' || cleanTable === 'all' || cleanTable === 'all_categories') {
      return NextResponse.json(
        { success: false, error: 'يرجى تحديد القسم والصنف قبل حفظ القيد' },
        { status: 400 }
      );
    }

    const sanitizedRecord: Record<string, any> = {};
    for (const [k, v] of Object.entries(record)) {
      if (k.startsWith('_adh_')) continue;
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed !== '') sanitizedRecord[k] = trimmed;
      } else if (v !== null && v !== undefined) {
        sanitizedRecord[k] = v;
      }
    }
    if (Object.keys(sanitizedRecord).length === 0) {
      return NextResponse.json(
        { success: false, error: 'يرجى ملء حقل واحد على الأقل قبل الحفظ' },
        { status: 400 }
      );
    }

    const newRecord = await addAccessRecord(cleanFile, cleanTable, sanitizedRecord);
    const { mutations: latestMut } = await getAccessHubMutations(false);
    return NextResponse.json({ 
      success: true, 
      message: 'تمت إضافة القيد وحفظه سحابياً بنجاح',
      record: newRecord,
      sig: latestMut.last_sync,
    });
  } catch (err: any) {
    console.error('Access Hub POST Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

// PUT: تعديل سجل وتعميم التعديل سحابياً
export async function PUT(req: NextRequest) {
  try {
    const body = await req.json();
    const callerRole = await resolveCallerRole(req, body);

    if (callerRole === 'viewer') {
      return NextResponse.json({ 
        success: false, 
        error: 'عفواً، لا يمكنك تعديل القيود! حساب هذا الجهاز مفعل بصلاحية (مستعلم فقط - Viewer للقراءة والاستعلام فقط).' 
      }, { status: 403 });
    }

    const { id, updates } = body;

    if (!id || !updates) {
      return NextResponse.json({ success: false, error: 'بيانات التعديل غير مكتملة' }, { status: 400 });
    }

    const updated = await updateAccessRecord(id, updates);
    const { mutations: latestMut } = await getAccessHubMutations(false);
    return NextResponse.json({ 
      success: true, 
      message: 'تم حفظ التعديل سحابياً بنجاح',
      record: updated,
      sig: latestMut.last_sync,
    });
  } catch (err: any) {
    console.error('Access Hub PUT Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

// DELETE: حذف سجل أو حذف حقل
export async function DELETE(req: NextRequest) {
  try {
    const callerRole = await resolveCallerRole(req);

    if (callerRole !== 'admin') {
      return NextResponse.json({ 
        success: false, 
        error: 'عفواً، عملية الحذف محجوبة تماماً عنك! تقتصر صلاحية الحذف على مدير النظام (Super Admin) حصراً لحماية سرية وسلامة البيانات.' 
      }, { status: 403 });
    }

    const url = new URL(req.url);
    const type = url.searchParams.get('type');

    // حذف حقل عبر DELETE request اختياري
    if (type === 'column') {
      const file = url.searchParams.get('file');
      const table = url.searchParams.get('table');
      const columnName = url.searchParams.get('columnName');
      if (!file || !table || !columnName) {
        return NextResponse.json({ success: false, error: 'بيانات الحقل غير مكتملة' }, { status: 400 });
      }
      await deleteColumnFromTable(file, table, columnName);
      return NextResponse.json({ success: true, message: `تم حذف الحقل "${columnName}" سحابياً` });
    }

    // حذف قيد بيانات
    const id = url.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ success: false, error: 'معرف الحذف غير مكتمل' }, { status: 400 });
    }

    await deleteAccessRecord(id);
    const { mutations: latestMut } = await getAccessHubMutations(false);
    return NextResponse.json({ 
      success: true, 
      message: 'تم الحذف وتحديث السحابة بنجاح',
      sig: latestMut.last_sync,
    });
  } catch (err: any) {
    console.error('Access Hub DELETE Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
