import PayerProgramLinks from '../components/jobs/PayerProgramLinks';
import { hasPageAccess } from '../lib/pagePermissions';
import { toSentryError } from '../lib/sentryError';
import { useEffect, useLayoutEffect, useRef, useState , useCallback, useMemo, Suspense } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Save, Plus, Trash2, Check, FileText, Beaker, Ban, MessageSquarePlus, Printer, CloudSun, MapPin, Truck, ClipboardList, FlaskConical, Bell, History, BookmarkPlus, GripVertical, ChevronUp, ChevronDown, Map as MapIcon, ShieldAlert, CalendarClock, AlertTriangle, Sprout, Send, Paperclip, StickyNote } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import SearchableSelect from '../components/ui/SearchableSelect';
import Badge, { type BadgeVariant } from '../components/ui/Badge';
import Modal from '../components/ui/Modal';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { lazyPanel } from '../components/lazyPanel';
import { logActivity } from '../lib/activityLogger';
import { notifyApplicatorDispatched, notifyApplicatorRescheduled, notifyApplicatorUndispatched } from '../lib/notificationTriggers';
import { supabase, assertRpcResult, assertTransferDataPresent, assertTransferResultForJob, hasRpcCode, isTransferInvoiceResultInvalid, RpcErrorCodes, sanitizeError, transferInvoiceErrorMessage } from '../lib/db';
import { warnIfOverCreditLimit } from '../lib/creditLimit';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { useUnconfirmedRecipeSaves } from '../hooks/useUnconfirmedRecipeSaves';
import { JobChangedBar } from '../components/jobs/ReloadJob';
import { useJobNoticeLog } from '../hooks/useJobNoticeLog';
import { useJobPostNotice } from '../hooks/useJobPostNotice';
import { emailInTime, jobTakesNotice, markSent, noticeGroundOf, NoticeUnread, READ_LIMIT_MS, readNoticeJob, RECORD_LIMIT_MS, within } from '../lib/jobPostNotice';
import { useLatestRef } from '../hooks/useLatestRef';
import { fingerprintIntentPayload, getIdempotencyBindingRejection, getIdempotencyMismatchResult, isDefinitiveRpcRejection } from '../lib/idempotency';
import { getLicenseStatus, licenseStatusLabel } from '../lib/licenseStatus';
import { generateWpsNoticePdf } from '../lib/wpsNoticePdf';
import { applyKeptEpa } from '../lib/jobEpa';
import { readFiledSpray, reportCrop, savedJobStillShown, sprayedFields, sprayedProducts } from '../lib/sprayRecordFigures';
import { readBatchReportPayers } from '../lib/batchReportPayers';
import { generateApplicatorSheetPdf, NO_MAP_PAGES_MESSAGE } from '../lib/applicatorSheetPdf';
import { describeApplicatorPrintFailure, prepareApplicatorSheetPrintData, printApplicatorMapPages } from '../lib/applicatorSheetPrintData';
import PrintOptionsDialog, { type ApplicatorPrintSelection } from '../components/jobs/PrintOptionsDialog';
import {
  buildApplicatorSheetData,
  requireApplicatorSheetPayers,
  parseCustomConfig,
  SHEET_FORMAT_LABELS,
  type ApplicatorSheetData,
  type ApplicatorSheetFormat,
} from '../lib/applicatorSheetData';
import { generateChemicalApplicationReportPdf } from '../lib/chemicalApplicationReportPdf';
import { useReportFarmChoice } from '../hooks/useReportFarmChoice';
import { farmOfReport } from '../lib/reportFarms';
import { fetchJobBilledCustomerRows, resolveBilledCustomers } from '../lib/billedCustomersResolver';
import { generateLoaderWorksheetPdf } from '../lib/loaderWorksheetPdf';
import { fetchLoaderWorksheetData } from '../lib/loaderWorksheetFetch';
import { readCrewJobsUnchanged } from '../lib/crewJobSnapshot';
import { PRODUCT_CREW_COLUMNS } from '../lib/crewProducts';
import { formRowTotal, newJobLoaderPrint } from '../lib/newJobLoaderPrint';
import { computeLoaderWorksheet, isGallonCapacityUnit } from '../lib/loaderWorksheet';
import { stampJobPrinted } from '../lib/printStamp';
import {
  ASSIGNED_VEHICLE_VESSEL_VALUE,
  buildLoaderVesselOptions,
  capacityForLoaderVesselSelection,
} from '../lib/loaderVesselOptions';
import { overrideSaveApplicatorId, shouldReassignApplicatorAfterSave, canGenerateWpsNotice, wpsNamedCopies, wpsNoticeCopies } from '../lib/jobSaveHelpers';
import { useFieldCentroid } from '../components/jobs/useFieldCentroid';
import { useLastPassDay } from '../components/jobs/useLastPassDay';
import Breadcrumbs from '../components/ui/Breadcrumbs';
import SectionCard from '../components/ui/SectionCard';
import SectionJumpBar from '../components/ui/SectionJumpBar';
import { parseLocalDate, todayInBusinessTz, BUSINESS_TIMEZONE } from '../lib/dateUtils';
import { isExactDecimalText, quantitySurvivesSave, quantityTimesDollarsCents } from '../lib/money';
import { applyChemEdit, applyChemUnitEdit, chemLineCostNotice, chemLineEntryDefect, chemUnitSizes, productStockUnit, chemLineBillingHazard, chemQuantityDisagreesWithRate, chemQuantityExpectedButZero, chemUnitUnspecifiedSides, unitHasCharacterSaveJobRefuses, fieldAcresSurvivesSave, fieldAppPricedQuantity, fmt4, rateDenominatorIsUnrecognized, recomputeChemRowForAcres, sumAcres, sumAcresExact, toGallonOrLbEquivalent, type ChemBillingHazard, type ChemUnitBlankSides } from '../lib/chemCalculator';
import { chemHazardText } from '../lib/chemHazardText';
import { billedOwnerAcres, invoiceRoundingDefect, stockUnitDefect } from '../lib/stockUnitDefect';
import { compareMixToMaxRates, normalizeRateUnit, overLabelRateText, phiHarvestWarning } from '../lib/labelGuardrails';
import { rateUnitOptionsForProduct, asProductForm } from '../lib/units';
import type { ProductForm } from '../types';
import {
  LABEL_RATE_GUARDRAIL_MODE_KEY,
  DEFAULT_GUARDRAIL_MODE,
  parseGuardrailMode,
  type GuardrailMode,
} from '../lib/labelGuardrailSetting';
import { computeSeason } from '../utils/season';
import { RecipeFixedTotals, type RecipeTotalChoices } from '../components/jobs/RecipeFixedTotals';
import { previewAmountText } from '../lib/loaderWeights';
import { catalogPriceText, pricingTierOf, repriceForCustomer, repriceMessage } from '../lib/customerReprice';
import { needsTotalChoice, recipeItemToChemRowSeed, chemRowsToRecipeItems, recipeItemDefect, getLastRecipeId, setLastRecipeId } from '../lib/recipeHelpers';
import { getStatedTierPriceCents } from '../lib/quoteCalc';
import { programItemToChemRowSeed, parseCropPrograms, orderProgramsForJob, type CropProgram } from '../lib/cropProgramHelpers';
import { moveItem, moveUp, moveDown } from '../lib/routeOrder';
import { billableAcres } from '../lib/fieldGeometry';
import {
  baselineWithFilledIn, boxOptions, differsFromFieldSetup, filledInShares, jobSplitCanChange, namedFields, payersNotReadMessage,
  keepSavedRow, paidByOne, readFieldPayers, readNoticeFarms, savedPayerName, sharesForSave, splitProblem, splitProblemMessage, withFieldShares, withoutPayerNames, type FieldPayers, type ShareRow,
} from '../lib/jobFieldPayers';
import { useFieldPayerReads } from '../components/jobs/useFieldPayerReads';
import { useFieldSetupSplits } from '../components/jobs/useFieldSetupSplits';
import { FieldSetupDiffers, FieldSharesHeader, PayersNotReadBar } from '../components/jobs/JobFieldPayerNotices';
import { CompletedJobPayerPick, PickNotRead } from '../components/jobs/CompletedJobPayerPick';
import { usePickedFields } from '../components/jobs/usePickedFields';
import AppliedRecordsManager from '../components/jobs/AppliedRecordsManager';
import CompletionAcresFields from '../components/jobs/CompletionAcresFields';
import { completionAcresInfo, confirmAcresMessage } from '../components/jobs/completionAcres';
import { useCompletionWeather } from '../components/jobs/useCompletionWeather';
import { CompletionReviewChangedError, useCompletionAcres, type CompletionAttempt } from '../components/jobs/useCompletionAcres';
import TankMismatchFlags from '../components/jobs/TankMismatchFlags';
import FieldWorkReview from '../components/jobs/FieldWorkReview';
import CrewCustomerContact from '../components/jobs/CrewCustomerContact';
import type { JobFieldPickerSelection } from '../components/jobs/jobFieldPicker';
import ApplicationServicePicker from '../components/field-app/ApplicationServicePicker';
import JobVehicleNotice from '../components/jobs/JobVehicleNotice';
import { ApplicationServiceBillingSummary, RigCarrierSourceHint, SourcedFromControl } from '../components/jobs/JobDetailOfficeAdditions';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLS_CUSTOMER_COLUMN,
  TODO_CONFIRM_JOB_APPLICATION_SERVICE_VENDOR_ID_COLUMN,
  loadApplicationServiceBilling,
  type ApplicationServiceBilling,
} from '../lib/jobServiceBillingSummary';
import {
  FIELD_SOURCED_FROM_DB_READY,
  customerSuppliedFromSourceVendor,
  jobSaveErrorMessage,
  jobStockPathForSourcing,
  jobSupportsVendorSourcing,
  legacyCustomerSuppliedLocked,
  loadActiveJobSourceVendors,
  loadJobChemicalSources,
  loadJobVendorDisplayData,
  loadCrewJobStockPath,
  loadJobStockPath,
  loadNewJobStockPath,
  sourceReadBlocksJobSave,
  type JobChemicalSourcesRead,
  type JobSourceVendor,
  type JobStockPathRead,
} from '../lib/jobSourcedFrom';
import {
  VEHICLE_CARRIER_DEFAULT_DB_READY,
  applyRigCarrierDefault,
  JOB_VEHICLE_COLUMNS,
  carrierRateSourceLabel,
  loadApplicationServiceRig,
  loadVehicleCarrierDefault,
  type CarrierRateOrigin,
} from '../lib/vehicleCarrierDefaults';
import { useChoiceRead } from '../hooks/useChoiceRead';
import { canChangeJobService, JOB_SERVICE_OWNER_ONLY_MESSAGE, serviceIsNewToJob } from '../lib/jobServiceRules';
import WatchdogFlagBanner from '../components/watchdog/WatchdogFlagBanner';
// U13 (#15-21/#111): job-scoped "Dispatch Locations" — reuses the SAME 3-step
// wizard the Dispatch Board uses, pre-scoped + pre-selected to this job.
import DispatchWizard from '../components/dispatch/DispatchWizard';
import type { DispatchLocation } from '../lib/dispatchWizard';
// Codex #16 P2: lazy-load the map component so the mapbox bundle is only fetched when
// the user actually opens the Map / Logs tab — not on every JobDetail page load (matters
// on field/mobile connections). JobAttachments is light, so it stays a static import.
const JobFieldMap = lazyPanel(() => import('../components/jobs/JobFieldMap'), 'job-map');
// The picker contains Mapbox GL, so keep it out of the normal job-editor load.
const JobFieldPickerModal = lazyPanel(() => import('../components/jobs/JobFieldPickerModal'));
import { loaderNumberError } from '../components/jobs/jobMassEdit';
import { editJobs, editJobsErrorMessage, summarizeEditJobs, type EditJobsChanges } from '../lib/editJobs';
import JobAttachments from '../components/jobs/JobAttachments';
import { LegacyLoaderWorksheet } from '../components/jobs/LegacyLoaderWorksheet';
import OwnerSplitNotice from '../components/jobs/OwnerSplitNotice';
import JobAmountTotals, { SprayedLineAmount } from '../components/jobs/JobAmountTotals';
import { useSprayedAmounts } from '../components/jobs/useSprayedAmounts';
import { LoaderWorksheetsPanel } from '../components/jobs/LoaderWorksheetsPanel';
import { loaderPanelProducts } from '../components/jobs/loaderPanelWeights';
import type { LoaderWorksheetDisplayMode } from '../lib/loaderWorksheets';
import QuickTaskModal from '../components/team/QuickTaskModal';
import ConfirmModal from '../components/ui/ConfirmModal';
import { BillJobConfirmModal, HandMadeBillNote } from '../components/field-invoices/HandMadeBillNotes';
import OtherRepNotice from '../components/jobs/OtherRepNotice';
import { OtherRepWarningContext, useOtherRepWarning } from '../hooks/useOtherRepWarning';
import type { JobRead, JobWritten } from '../components/jobs/useFieldWork';
import RelatedNotes from '../components/team/RelatedNotes';
import { Sentry } from '../lib/sentry';
import { fetchAllRows } from '../lib/pagedRead';
import type { JobStatus, Customer, Product, Field, JobVehicle, Profile, BlendRecipe, BlendRecipeItem, LinkedEntityType, UnitConversion } from '../types';

import type { Database, Json } from '../types/supabase';
import type { ProductOptionPresentationModel } from '../components/products/ProductOptionPresentation';
import { JobChemicalProductPicker } from '../components/jobs/JobChemicalProductPicker';
import JobLabelCorrectionsNotice from '../components/jobs/JobLabelCorrectionsNotice';
import { isJobMoneyKey, jobMoneyEdit, NO_UNREADABLE_MONEY, dollarsTextFromCents, unreadableMoneyDefect } from '../lib/jobPriceEntry';
import { JobChemicalPriceBox, JobChemicalPriceNotice } from '../components/jobs/JobChemicalPriceBox';
import { buildJobChemicalsPayload, calculateJobChemicalTotals, costTextWhenBillableAgain, jobChemicalCostFromRecord, withVendorDecidedSupply } from '../lib/jobChemicalPayload';
import {
  FIELD_BILLING_DEFAULT_CREW_COLUMNS, JOB_CHEMICAL_COLUMNS, JOB_CHEMICAL_CREW_COLUMNS,
  JOB_COLUMNS, JOB_CREW_COLUMNS, JOB_FIELD_SHARE_CREW_COLUMNS, PRODUCT_COLUMNS, withAdminCosts,
  TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLING_COLUMNS,
} from '../lib/costFields';
import { JOB_CHANGED_SINCE_LOADED_MESSAGE, readJobEditVersion, withOwnDispatches, type JobEditVersion } from '../lib/jobStaleEdit';
import { EmailUnconfirmedError } from '../lib/emailService';
import {
  parsePreNotificationTemplate,
  renderPreNotification,
  buildPreNotificationEmailPayload,
  countSentPreNotifications,
  describePreNotificationSend,
  preNoticeChangedWords,
  preNoticeLogState,
  preNoticeNobodyWords,
  preNoticeWords,
  type PreNoticeList,
  sendAgainWords,
  sendCounts,
} from '../lib/preNotification';
import { markOwed, PRE_NOTICE_TOO_LATE, preNoticeLogText, preNoticeRef, preNoticeRefusal, preNoticeStopNow, preNoticeTryIsOver, readPreNoticeList, savedAsConfirmed, type OwedMark } from '../lib/jobPreNotice';
import {
  describeJobNoticeSend,
} from '../lib/postNotification';
import { pageRefusal } from '../lib/pageRefusal';

// Only the customer columns this page uses (Taha audit 30 Nov, MED 1). Crew read names from customers_crew, which has no
// pricing tier or default service: crew never price or create jobs.
// Crew also see who to call and where the farm ships to (Mason, 2026-12-06): every column here must exist on the view.
const CREW_JOB_CUSTOMER_COLUMNS = 'id, farm_name, account_number, phone, contact_name, shipping_address';
const JOB_CUSTOMER_COLUMNS = 'id, farm_name, account_number, assigned_tier, default_application_service_id, default_application_service:application_services(is_active)';
// The contact fields come only from the crew read; office reads leave them off.
type JobCustomer = Pick<Customer, 'id' | 'farm_name' | 'account_number' | 'assigned_tier' | 'default_application_service_id'>
  & Partial<Pick<Customer, 'phone' | 'contact_name' | 'shipping_address'>> & { default_application_service?: { is_active: boolean } | null };

type PickerProduct = Product & ProductOptionPresentationModel;

interface JobDbRow {
  id: string;
  job_number: string;
  status: JobStatus;
  deleted_at?: string | null;
  customer_id: string;
  job_date: string;
  scheduled_time?: string | null;
  applicator_id?: string | null;
  vehicle_id?: string | null;
  recipe_id?: string | null;
  /** U3 (#52): drives the per-acre service fee on transfer_job_to_invoice. */
  application_service_id?: string | null;
  created_by?: string | null;
  field_ended_unsprayed_at?: string | null;
  [TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLS_CUSTOMER_COLUMN]?: boolean | null;
  [TODO_CONFIRM_JOB_APPLICATION_SERVICE_VENDOR_ID_COLUMN]?: string | null;
  application_service?: { name: string } | null;
  notes?: string | null;
  batch_id?: string | null;
  // Field-app parity #1: scheduling + memo fields.
  call_date?: string | null;
  date_proposed?: string | null;
  time_proposed?: string | null;
  schedule_date?: string | null;
  date_expires?: string | null;
  consultant_id?: string | null;
  // Field-app parity #6: filterable ground crew (set via direct .update()).
  ground_crew_id?: string | null;
  loader_comment?: string | null;
  additional_info?: string | null;
  internal_memo?: string | null;
  // Field-app parity #10: loader-worksheet inputs (set via direct .update(), like
  // ground_crew_id — the save_job 6-arg contract is frozen). carrier_rate_gpa =
  // gallons of carrier (water) per acre; loader_tank_capacity = optional per-job
  // tank-capacity override (else the assigned vehicle's capacity_gallons).
  carrier_rate_gpa?: number | null;
  loader_tank_capacity?: number | null;
  job_fields?: Array<{
    field_id: string;
    acres_to_treat?: number | null;
    planted_acres?: number | null;
    crop?: string | null;
    strip?: string | null;
    pests?: string | null;
    sort_order: number;
    field?: { field_name: string } | null;
  }>;
  job_chemicals?: Array<{
    id: string;
    product_id: string;
    quantity?: number | null;
    unit?: string | null;
    rate_per_acre?: number | null;
    rate_unit?: string | null;
    cost_per_unit_cents?: number | null;
    catalog_cost_per_line_unit_dollars?: string | null;
    price_per_unit_cents?: number | null;
    diluent_rate?: number | null;
    rei_hours?: number | null;
    phi_days?: number | null;
    warehouse?: string | null;
    vendor?: string | null;
    customer_supplied?: boolean | null;
    sort_order: number;
    /** F06: 'rate' | 'qty' | null; absent on a pre-apply schema (select is `*`). */
    driver?: string | null;
    product?: { product_name: string; product_form?: string | null } | null;
  }>;
  job_field_shares?: Array<{
    field_id: string;
    customer_id: string;
    split_pct?: number;
    is_primary: boolean;
    /** Office read only. */
    payer?: { farm_name: string; is_active: boolean } | null;
  }>;
  applied_info?: Array<{
    wind_speed?: number | null;
    wind_direction?: string | null;
    temperature?: number | null;
    humidity?: number | null;
    actual_gallons_applied?: number | null;
    notes?: string | null;
    actual_start_time?: string | null;
  }> | {
    wind_speed?: number | null;
    wind_direction?: string | null;
    temperature?: number | null;
    humidity?: number | null;
    actual_gallons_applied?: number | null;
    notes?: string | null;
    actual_start_time?: string | null;
  } | null;
  quote_id?: string | null;
  quote_section_id?: string | null;
  quote?: { quote_number: string } | null;
  quote_section?: { section_name: string } | null;
  // #10: the assigned vehicle's capacity, embedded so the loader worksheet keeps
  // a capacity fallback even when the vehicle is INACTIVE (loadLookups filters
  // vehicles to status='active', so selectedVehicle would be undefined for it).
  vehicle?: { vehicle_name: string; capacity_gallons?: number | null; capacity_unit?: string | null } | null;
}

// replayed: a retry after a lost reply got the first save's stored result (20270302160000).
interface SaveJobResult { job_id: string; replayed?: boolean }
interface CompleteJobResult { record_number: string }
function blankNumbersAsNull<T extends Record<'wind_speed' | 'temperature' | 'humidity' | 'actual_gallons_applied', string>>(info: T) {
  return {
    ...info,
    wind_speed: info.wind_speed || null,
    temperature: info.temperature || null,
    humidity: info.humidity || null,
    actual_gallons_applied: info.actual_gallons_applied || null,
  };
}
type CompleteJobRequest = Database['public']['Functions']['complete_job']['Args'];
interface TransferJobResult {
  // Checked against the route's job before the request key is retired.
  job_id: string;
  invoice_id: string;
  // single-owner path returns the invoice number; the multi-owner group path returns
  // the group fields instead (U7). invoice_id is always the anchor member to navigate to.
  invoice_number?: string;
  invoice_ids?: string[];
  invoice_group_id?: string;
  invoice_count?: number;
  split?: boolean;
}

const statusVariant: Record<JobStatus, BadgeVariant> = {
  scheduled: 'info',
  in_progress: 'warning',
  completed: 'success',
  cancelled: 'default',
  invoiced: 'success',
};

/** The notice before spraying as the window shows it: ref is what a try stands on, log the earlier notices, words the whole text. */
interface PreNoticeSeen { list: PreNoticeList; ref: string; log: string; words: string }

// One page of sections (Style D). The old tab keys stay valid in ?tab= deep links (the
// Jobs list's "Map / Logs" action opens ?tab=map_logs); each now scrolls to its section.
type TabKey = 'locations' | 'chemicals' | 'loader' | 'applied' | 'map_logs' | 'notifications';
const TAB_SECTION_ID: Record<TabKey, string> = {
  locations: 'job-scheduling',
  chemicals: 'job-chemicals',
  loader: 'job-loader',
  applied: 'job-applied',
  map_logs: 'job-map',
  notifications: 'job-notifications',
};

interface ChemRow {
  id?: string;
  product_id: string;
  product_name: string;
  quantity: string;
  unit: string;
  rate_per_acre: string;
  rate_unit: string;
  cost_per_unit_cents: string;
  catalog_cost_per_line_unit_dollars?: string | null;
  cost_manually_entered?: boolean;
  cost_from_catalog?: boolean;
  price_per_unit_cents: string;
  /** The screen filled this price from the catalog: only such a price follows a customer change. Never saved. */
  price_from_catalog?: true;
  /** Text in the cost or price box that is not a dollar amount; its cents are blank until it is fixed. Never saved. */
  cost_unreadable?: string;
  price_unreadable?: string;
  /** The product's form as read with the saved job. Never saved. */
  saved_product_form?: ProductForm | null;
  /** lineNumbers() as loaded, to tell an untouched saved line from an edited one. */
  saved_numbers?: string;
  // Field-app parity #1: chemical extras.
  diluent_rate: string;
  rei_hours: string;
  phi_days: string;
  warehouse: string;
  vendor: string;
  /** #53/#54: grower brought this product — apply it, but don't deduct our
   *  inventory or bill for it. Persisted to job_chemicals.customer_supplied. */
  customer_supplied: boolean;
  source_vendor_id?: string | null;
  sort_order: number;
  /** Which field the user last drove — so an acreage change re-derives the OTHER
   *  field and never silently rewrites a hand-entered quantity (Codex P2).
   *  'rate' = quantity follows; 'qty' = rate follows. PERSISTED since F06
   *  (2026-09-03) on job_chemicals.driver and read back on reload, so a reloaded
   *  line follows the side the operator actually typed. undefined = UNKNOWN (a
   *  line saved before that column existed, or written by the close-quote /
   *  recipe paths), which an acreage change leaves EXACTLY AS SAVED; the
   *  chemRowDefects mirror then shows the disagreement on the row instead of
   *  letting save_job roll the whole save back. */
  driver?: 'rate' | 'qty';
}

const NO_FIELD_NAME = 'Field (name not loaded)';

interface FieldRow {
  field_id: string;
  field_name: string;
  acres_to_treat: string;
  // Field-app parity #1: per-field agronomy.
  planted_acres: string;
  crop: string;
  strip: string;
  pests: string;
  sort_order: number;
}

const JOB_DETAIL_COLUMNS = `
  ${JOB_COLUMNS},
  customer:customers(farm_name),
  vehicle:vehicles(vehicle_name, capacity_gallons, capacity_unit),
  quote:quotes!jobs_quote_id_fkey(quote_number),
  quote_section:quote_sections!jobs_quote_section_id_fkey(section_name),
  job_fields(*, field:fields(field_name)),
  job_chemicals(${JOB_CHEMICAL_COLUMNS}, product:products(product_name, product_form)),
  job_field_shares(*, payer:customers!job_field_shares_customer_id_fkey(farm_name, is_active)),
  job_location_dispatches(job_field_id, applicator_id, crew_id, dispatch_status),
  applied_info:job_applied_info(*),
  application_service:application_services(name)
`;
function fetchJobDetailRecord(jobId: string, office: boolean) {
  const query = office
    ? supabase.from('jobs').select(JOB_DETAIL_COLUMNS)
    : supabase.from('jobs_crew').select(`
        ${JOB_CREW_COLUMNS},
        customer:customers_crew(farm_name),
        vehicle:vehicles(vehicle_name, capacity_gallons, capacity_unit),
        quote:quotes!jobs_quote_id_fkey(quote_number),
        quote_section:quote_sections!jobs_quote_section_id_fkey(section_name),
        job_fields(*, field:fields(field_name)),
        job_location_dispatches(job_field_id, applicator_id, crew_id, dispatch_status),
        applied_info:job_applied_info(*),
        application_service:application_services_crew(name)
      `);
  return query.eq('id', jobId).single();
}

type JobApplicationServiceBillingColumnsRead =
  | { available: true; billsCustomer: boolean; outsideVendorId: string | null }
  | { available: false; error: unknown };

type JobApplicationServiceBillingSnapshot = {
  jobId: string;
  createdBy: string | null;
  serviceId: string | null;
  billing: ApplicationServiceBilling | null;
  loadFailed: boolean;
};

type ApplicationServiceBillingPreview = {
  jobKey: string;
  serviceId: string;
  billing: ApplicationServiceBilling | null;
  loadFailed: boolean;
};

async function fetchJobApplicationServiceBillingColumns(jobId: string): Promise<JobApplicationServiceBillingColumnsRead> {
  try {
    const { data, error } = await supabase
      .from('jobs')
      .select(TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLING_COLUMNS)
      .eq('id', jobId)
      .maybeSingle();
    if (error) return { available: false, error };
    const row = data as unknown as Record<string, unknown> | null;
    const billsCustomer = row?.[TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLS_CUSTOMER_COLUMN];
    const outsideVendorId = row?.[TODO_CONFIRM_JOB_APPLICATION_SERVICE_VENDOR_ID_COLUMN];
    if (!row || typeof billsCustomer !== 'boolean'
        || (outsideVendorId !== null && typeof outsideVendorId !== 'string')) {
      return { available: false, error: new Error('Job application-service billing details could not be loaded') };
    }
    return { available: true, billsCustomer, outsideVendorId };
  } catch (error) {
    return { available: false, error };
  }
}

async function fetchCrewJobDetailRows(jobId: string) {
  const [chemicals, shares, payers] = await Promise.all([
    supabase.from('job_chemicals_crew')
      .select(`${JOB_CHEMICAL_CREW_COLUMNS}, product:products_crew(product_name)`)
      .eq('job_id', jobId),
    supabase.from('job_field_shares_crew')
      .select(JOB_FIELD_SHARE_CREW_COLUMNS)
      .eq('job_id', jobId),
    fetchJobBilledCustomerRows(jobId).catch((error: unknown) => {
      Sentry.captureException(toSentryError(error), { extra: { context: 'job_detail_crew_payers' } });
      return null;
    }),
  ]);
  const payerLabels = new Map<string, string>();
  for (const payer of payers ?? []) {
    if (!payer.farm_name) continue;
    payerLabels.set(payer.customer_id, payer.account_number
      ? `${payer.farm_name} (${payer.account_number})`
      : payer.farm_name);
  }
  return { chemicals, shares, payerLabels: payers === null ? null : payerLabels };
}

// Crew read the job and its rows in two requests; they are read together and read again if an office save landed between.
async function readCrewJobDetail(jobId: string) {
  return readCrewJobsUnchanged([jobId], async () => {
    const record = await fetchJobDetailRecord(jobId, false);
    return { record, rows: record.error ? undefined : await fetchCrewJobDetailRows(jobId) };
  });
}

const unsplitFieldIds = (job: JobDbRow, shares: ShareRow[]) => (job.job_fields || [])
  .map((field) => field.field_id)
  .filter((fieldId) => fieldId && !shares.some((share) => share.field_id === fieldId));

/** On a planned job one farm saved for a whole field decides nothing: the start takes Field Setup's split, or the owner. So does the page. */
const passedOver = (job: JobDbRow, saved: ShareRow[]) => new Set(!job.deleted_at && job.status === 'scheduled' ? paidByOne(saved) : []);

/** The office's rows: what is saved, and for a field with nothing saved Field Setup's split, else its owner. Never the job's customer. */
async function fetchOfficeShares(job: JobDbRow, saved: ShareRow[]) {
  const live = !job.deleted_at;
  const paidByOneFarm = passedOver(job, saved);
  const shares = saved.filter((share) => !paidByOneFarm.has(share.field_id));
  const fieldIds = unsplitFieldIds(job, shares);
  if (fieldIds.length === 0) return { shares, defaultsError: null, unreadFieldIds: [], unreadSavedRows: [] };
  // On a started job the owner is the one locked for it.
  const { payers, error } = await readFieldPayers(fieldIds, live && job.status === 'in_progress' ? job.id : undefined);
  const canChange = jobSplitCanChange(job.status, !live);
  for (const [fieldId, answer] of payers) {
    shares.push(...keepSavedRow(filledInShares(fieldId, answer, canChange), saved));
  }
  const unreadFieldIds = fieldIds.filter((fieldId) => !payers.has(fieldId));
  return { shares, defaultsError: error, unreadFieldIds, unreadSavedRows: saved.filter((share) => unreadFieldIds.includes(share.field_id)) };
}

const NO_MORE_FARMS = { refusal: null, farmsOf: (): string[] => [], nameOf: (): string | undefined => undefined };

/** What the server adds to the farms of a WPS notice, or why none may be printed: no answer, or a job that is not as the page has it. */
async function officeNoticeFarms(jobId: string, status: JobStatus) {
  try {
    const { started, ...farms } = await readNoticeFarms(jobId);
    return started === (status !== 'scheduled') ? { refusal: null, ...farms }
      : { refusal: 'The WPS notice was not printed: this job was started or cancelled since this page read it. Reload the page, then print it.' };
  } catch (err) {
    Sentry.captureException(toSentryError(err), { extra: { context: 'wps_notice_farms' } });
    return { refusal: 'The WPS notice was not printed: we could not check who pays for this job. Try again.' };
  }
}

async function fetchJobDetailShares(job: JobDbRow, office: boolean) {
  const saved: ShareRow[] = (job.job_field_shares || []).map((share) => ({
    field_id: share.field_id,
    customer_id: share.customer_id,
    split_pct: share.split_pct?.toString() || '',
    is_primary: share.is_primary,
    payerLabel: savedPayerName(share.payer),
  }));
  if (office) return fetchOfficeShares(job, saved);
  // The crew's rows carry no percent: one row alone for a field is the whole of it, as every saved split is 100%.
  const paidByOneFarm = passedOver(job, saved.map((share) => ({ ...share, split_pct: '100' })));
  const shares = saved.filter((share) => !paidByOneFarm.has(share.field_id));
  const fieldsNeedingSeed = unsplitFieldIds(job, shares);
  if (fieldsNeedingSeed.length === 0) return { shares, defaultsError: null, unreadFieldIds: [], unreadSavedRows: [] };

  // Crew see names only: Field Setup's payers, else the one farm saved, else the job's customer.
  const { data: defaults, error: defaultsError } = await supabase.from('field_billing_defaults_crew')
    .select(FIELD_BILLING_DEFAULT_CREW_COLUMNS).in('field_id', fieldsNeedingSeed);
  if (defaultsError) return { shares, defaultsError, unreadFieldIds: [], unreadSavedRows: [] };
  type FieldDefault = { field_id: string; customer_id: string; split_pct?: number; is_primary: boolean };
  const defaultsByField = new Map<string, FieldDefault[]>();
  const entries: FieldDefault[] = defaults ?? [];
  for (const entry of entries) {
    const list = defaultsByField.get(entry.field_id) ?? [];
    list.push(entry);
    defaultsByField.set(entry.field_id, list);
  }
  for (const fieldId of fieldsNeedingSeed) {
    const entries = defaultsByField.get(fieldId);
    const oneFarm = saved.find((share) => share.field_id === fieldId);
    if (entries?.length) {
      shares.push(...keepSavedRow(entries.map((entry) => ({
        field_id: fieldId, customer_id: entry.customer_id,
        split_pct: entry.split_pct?.toString() ?? '', is_primary: entry.is_primary,
      })), saved));
    } else if (oneFarm) {
      shares.push(oneFarm);
    } else if (job.customer_id) {
      shares.push({ field_id: fieldId, customer_id: job.customer_id, split_pct: '', is_primary: true });
    }
  }
  return { shares, defaultsError, unreadFieldIds: [], unreadSavedRows: [] };
}

function sourceReadCoversJobChemicalRows(
  featureReady: boolean,
  isCrew: boolean,
  sourceRead: JobChemicalSourcesRead,
  job: JobDbRow,
): boolean {
  if (!featureReady || isCrew) return true;
  // Both ways: a source row the job read lacks means the two reads saw different lines (lane A R2).
  if (!sourceRead.available || !Array.isArray(job.job_chemicals)) return false;
  const sourceIds = Object.keys(sourceRead.sourcesByChemicalId);
  return sourceIds.length === job.job_chemicals.length
    && job.job_chemicals.every((chemical) => Object.prototype.hasOwnProperty.call(sourceRead.sourcesByChemicalId, chemical.id));
}

// A saved vendor the screen could not name is not "read" either (lane A R3); true when there are none.
function chemicalSourcesFullyRead(
  sourceReadCoversRows: boolean,
  vendorDisplay: { sourceVendorIds: string[]; available: boolean },
): boolean {
  return sourceReadCoversRows && (vendorDisplay.sourceVendorIds.length === 0 || vendorDisplay.available);
}

async function fetchJobDetailSupplementalReads(
  jobId: string,
  job: JobDbRow,
  isEditable: boolean,
  isCrew: boolean,
) {
  const billingColumnsPromise = APPLICATION_SERVICE_BILLING_DB_READY && !isCrew && job.application_service_id
    ? fetchJobApplicationServiceBillingColumns(jobId)
    : Promise.resolve(null);
  const [sharesRead, sourceRead, billingColumnsRead] = await Promise.all([
    fetchJobDetailShares(job, isEditable),
    FIELD_SOURCED_FROM_DB_READY && !isCrew
      ? loadJobChemicalSources(jobId)
      : Promise.resolve<JobChemicalSourcesRead>({ available: false, sourcesByChemicalId: {} }),
    billingColumnsPromise,
  ]);
  const sourceReadCoversRows = sourceReadCoversJobChemicalRows(FIELD_SOURCED_FROM_DB_READY, isCrew, sourceRead, job);
  const vendorDisplay = await loadJobVendorDisplayData({
    sourceVendorIds: sourceReadCoversRows ? Object.values(sourceRead.sourcesByChemicalId) : [],
    includeSourceVendors: sourceReadCoversRows && FIELD_SOURCED_FROM_DB_READY && !isCrew,
  });
  const savedApplicationServiceBilling = billingColumnsRead?.available
    ? { billsCustomer: billingColumnsRead.billsCustomer, outsideVendorId: billingColumnsRead.outsideVendorId }
    : null;
  return {
    shares: sharesRead.shares,
    defaultsError: sharesRead.defaultsError,
    unreadPayerFieldIds: sharesRead.unreadFieldIds,
    unreadSavedRows: sharesRead.unreadSavedRows,
    sourceRead,
    sourceReadCoversRows,
    chemicalSourcesRead: chemicalSourcesFullyRead(sourceReadCoversRows, vendorDisplay),
    vendorDisplay,
    savedApplicationServiceBilling,
    applicationServiceBillingLoadFailed: APPLICATION_SERVICE_BILLING_DB_READY && !isCrew && !!job.application_service_id
      && (!billingColumnsRead || !billingColumnsRead.available),
    billingColumnsError: billingColumnsRead && !billingColumnsRead.available ? billingColumnsRead.error : null,
  };
}

const lineNumbers = (row: Pick<ChemRow, 'quantity' | 'unit' | 'rate_per_acre' | 'rate_unit'>) => [row.quantity, row.unit, row.rate_per_acre, row.rate_unit].join('|');

function jobChemicalEditorRows(
  chemicals: JobDbRow['job_chemicals'],
  vendorsByChemicalId: Record<string, string | null>,
): ChemRow[] {
  return (chemicals || []).map((chemical) => {
    const sourceVendorId = vendorsByChemicalId[chemical.id] ?? null;
    const driver = chemical.driver === 'rate' || chemical.driver === 'qty' ? chemical.driver : undefined;
    const row: ChemRow = {
      id: chemical.id,
      driver,
      product_id: chemical.product_id,
      product_name: chemical.product?.product_name || '',
      saved_product_form: asProductForm(chemical.product?.product_form ?? null),
      quantity: String(chemical.quantity ?? 0),
      unit: chemical.unit || '',
      rate_per_acre: String(chemical.rate_per_acre ?? ''),
      rate_unit: chemical.rate_unit || '',
      ...jobChemicalCostFromRecord(chemical),
      price_per_unit_cents: String(chemical.price_per_unit_cents ?? 0),
      diluent_rate: String(chemical.diluent_rate ?? ''),
      rei_hours: String(chemical.rei_hours ?? ''),
      phi_days: String(chemical.phi_days ?? ''),
      warehouse: chemical.warehouse || '',
      vendor: chemical.vendor || '',
      customer_supplied: chemical.customer_supplied ?? false,
      source_vendor_id: sourceVendorId,
      sort_order: chemical.sort_order,
    };
    return { ...row, saved_numbers: lineNumbers(row) };
  });
}

// Blank, or any exact spelling of zero ('0', '0.0'): a malformed amount such as '0.5' stays for
// chemRowDefects to refuse.
const isBlankOrZeroAmount = (raw: string) => raw === '' || (isExactDecimalText(raw) && !/[1-9]/.test(raw));

// Everything on a line that belongs to its product. Changing the product resets all of it,
// so one product's dose, money or "customer supplied" tick never carries to another.
// The amount is blank, not 0: the invoice refuses a line with no amount, so the save asks for one.
const BLANK_PRODUCT_FIELDS = {
  product_name: '', quantity: '', unit: '', rate_per_acre: '', rate_unit: '', driver: undefined,
  cost_per_unit_cents: '0', price_per_unit_cents: '0', price_from_catalog: undefined, rei_hours: '', phi_days: '', vendor: '',
  ...NO_UNREADABLE_MONEY,
  customer_supplied: false, source_vendor_id: null,
} satisfies Partial<ChemRow>;

function convertedCatalogCostText(
  catalogCost: number | null,
  stockUnit: string | undefined,
  lineUnit: string,
  productForm: ProductForm | null | undefined,
): string | null {
  if (catalogCost == null || !stockUnit || !lineUnit.trim()) return null;
  const stock = jobCostUnit(stockUnit);
  const form = productForm ?? (stock === 'lb' || stock === 'ton' ? 'dry' : null);
  const line = jobCostUnit(lineUnit);
  const factor = line === stock ? 1 : fieldAppPricedQuantity(1, line, stock, form);
  // Older saves read the whole-cent field; current saves cost from the original stock rate.
  return factor == null ? null : quantityTimesDollarsCents(factor, catalogCost).toString();
}

function jobCostUnit(raw: string): string | null {
  const unit = normalizeRateUnit(raw);
  return unit === 'oz' && /^(fl|fluid)/i.test(raw.trim()) ? 'fl oz' : unit;
}

function sameJobCostMaterial(a: ChemRow, b: ChemRow, form: ProductForm | null): boolean {
  if (a.product_id !== b.product_id) return false;
  const left = jobCostUnit(a.unit);
  const right = jobCostUnit(b.unit);
  return left === right || fieldAppPricedQuantity(1, left, right, form) === 1;
}

function hasSavedDestinationRate(row: ChemRow, savedRows: ChemRow[], form: ProductForm | null): boolean {
  return savedRows.some((saved) => (saved.source_vendor_id ?? null) === (row.source_vendor_id ?? null)
    && !saved.customer_supplied && sameJobCostMaterial(row, saved, form));
}

function pickedChemicalCost(
  row: ChemRow, product: PickerProduct, fallbackCents: number, admin: boolean, savedRows: ChemRow[],
): Pick<ChemRow, 'cost_per_unit_cents' | 'cost_from_catalog'> {
  const canCalculate = product.current_cost != null || hasSavedDestinationRate(row, savedRows, product.product_form);
  return {
    cost_per_unit_cents: admin && !canCalculate ? '' : fallbackCents.toString(),
    cost_from_catalog: admin && canCalculate,
  };
}

/** A reopened line whose saved cost is the catalog's. A supplier's own cost is not, so it is left to re-enter. */
function refillsCatalogCost(row: ChemRow, admin: boolean, product: Product | undefined): boolean {
  if (row.cost_from_catalog) return true;
  if (!admin || row.source_vendor_id || product?.current_cost == null) return false;
  if (row.catalog_cost_per_line_unit_dollars != null) return true;
  // A line saved in the stock unit keeps no separate basis: its cost is the catalog's when it still equals it.
  const sizes = chemUnitSizes(row.unit, productStockUnit(product), product.product_form);
  return !row.cost_manually_entered && sizes != null && sizes.from === sizes.to
    && row.cost_per_unit_cents === quantityTimesDollarsCents(1, product.current_cost).toString();
}

/** What a changed line unit cleared. A cost taken to be the catalog's only because it equals it is named, so an agreed one can be typed again. */
function unitChangeNotice(row: ChemRow, value: string, admin: boolean, refillsCost: boolean): string {
  const changed = `The Unit changed from ${row.unit} to ${value}. The line's`;
  if (admin && !refillsCost) return `${changed} cost and price were entered per ${row.unit}, so they were cleared — re-enter them per ${value} before saving.`;
  const assumed = refillsCost && !row.cost_from_catalog && row.catalog_cost_per_line_unit_dollars == null
    ? ' Its cost matched the catalog, so the job will use the catalog cost. If it was an agreed cost, type it.' : '';
  return `${changed} price was entered per ${row.unit}, so it was cleared — re-enter it per ${value} before saving.${assumed}`;
}

function costAfterUnitEdit(row: ChemRow, value: string, product: Product | undefined, admin: boolean): string {
  if (!admin) return '0';
  if (!row.cost_from_catalog) return '';
  return convertedCatalogCostText(product?.current_cost ?? null,
    productStockUnit(product), value, product?.product_form) ?? '0';
}

function costWhenBillableAgain(
  row: ChemRow,
  product: PickerProduct | undefined,
  batchJob: boolean,
  { costIsTyped, wasSupplied }: { costIsTyped: boolean; wasSupplied: boolean },
): Pick<ChemRow, 'cost_per_unit_cents' | 'cost_from_catalog'> {
  const rawCost = row.cost_per_unit_cents.trim();
  // An ordinary customer-supplied line may be saved at $0 for want of a cost, and save_job would reuse that $0
  // over the catalog cost. So an admin types the cost it bills at; a cost typed just now (0 too) stands.
  if (!batchJob && wasSupplied && costIsTyped && !row.cost_manually_entered && isBlankOrZeroAmount(rawCost)) {
    return { cost_per_unit_cents: '', cost_from_catalog: false };
  }
  if (!batchJob || row.cost_manually_entered || (!product && !wasSupplied) || !isBlankOrZeroAmount(rawCost)) {
    return { cost_per_unit_cents: row.cost_per_unit_cents };
  }
  const stockUnit = productStockUnit(product);
  const catalogCost = product?.current_cost ?? (wasSupplied ? null : 0);
  const fieldCost = costTextWhenBillableAgain(rawCost, stockUnit, row.unit, catalogCost, costIsTyped);
  if (!costIsTyped || !wasSupplied) {
    return { cost_per_unit_cents: fieldCost, cost_from_catalog: false };
  }
  const convertedCost = convertedCatalogCostText(catalogCost, stockUnit, row.unit, product?.product_form);
  return convertedCost == null
    ? { cost_per_unit_cents: '', cost_from_catalog: false }
    : { cost_per_unit_cents: convertedCost, cost_from_catalog: true };
}

// A line that stops being customer supplied (un-ticked, or on a batch job moved off vendor
// "Customer") bills again. It may have been saved at $0 only because it was customer supplied, so
// a $0 or blank price is re-priced from the catalog at the customer's tier (a stated $0 included);
// with no stated price or no known tier it is blanked and chemRowDefects asks for one, instead of
// billing it at $0. On a batch job a $0 cost is re-costed the way save_job costs it.
function priceWhenBillableAgain(row: ChemRow, product: Product | undefined, pricingTier: unknown): string {
  if (!row.product_id || row.price_unreadable !== undefined || !isBlankOrZeroAmount(row.price_per_unit_cents.trim())) return row.price_per_unit_cents;
  if (!product) return '';
  return catalogPriceText(product, row.unit, pricingTierOf(pricingTier));
}

/**
 * True when the database refused the recipe's contents. It looks up the retry key before it reads them, so no
 * earlier try with that key saved. A refused sign-in or role comes before the lookup and proves nothing.
 */
function recipeWasNeverSaved(error: unknown): boolean {
  const { code, message } = error as { code?: unknown; message?: unknown };
  return /^2[23]/.test(String(code)) || String(message).startsWith('ITEM_INVALID');
}

/** Which unit is missing and what to pick, as the end of "This line cannot be saved because …". */
function blankUnitReason({ stockBlank, rateBlank }: ChemUnitBlankSides, row: Pick<ChemRow, 'unit' | 'rate_unit'>, isCrew: boolean): string {
  // '/ac' on its own is not blank, but it names no unit either.
  const missing = (name: string, value: string) => (value.trim() ? `its ${name}, ${value.trim()}, names no unit` : `its ${name} is blank`);
  const pickTotal = 'the unit the total is counted in, such as Gal or Lb';
  const pickRate = 'the unit the rate is measured in, such as fl oz or Gal';
  const both = !row.unit.trim() && !row.rate_unit.trim() ? 'its Unit and its Rate Unit are both blank'
    : `${missing('Unit', row.unit)} and ${missing('Rate Unit', row.rate_unit)}`;
  const side = stockBlank && rateBlank ? both : stockBlank ? missing('Unit', row.unit) : missing('Rate Unit', row.rate_unit);
  if (isCrew) return `${side}, so the total applied cannot be checked against the rate`;
  return `${side}. Pick ${[stockBlank && pickTotal, rateBlank && pickRate].filter(Boolean).join(', and ')}`;
}

const decimalsHint = (typed: string): string => (/\.\d{5}/.test(typed) ? ', with 4 decimals or fewer' : '');

/** A typed total the first product picked cannot be counted in is cleared, never re-labelled; this says so. */
function clearedTotalNotice(before: ChemRow, after: ChemRow): string | null {
  if (isBlankOrZeroAmount(before.quantity.trim()) || before.driver !== 'qty' || after.quantity !== '') return null;
  return `${after.product_name || 'The product'} is counted in ${after.unit}, so the total of ${before.quantity} ${before.unit} was cleared. Type the total in ${after.unit}${decimalsHint(before.quantity)}.`;
}

/** Says so when a new product drops the old one's customer-supplied tick or source, or has no usual rate to fill in, or null. */
function productPickNotice(before: ChemRow, after: ChemRow): string | null {
  if (!before.product_id) return clearedTotalNotice(before, after);
  if (before.product_id === after.product_id) return null;
  const supplied = before.customer_supplied || before.source_vendor_id
    ? `${after.product_name || 'The new product'} is billed as our product: ${before.product_name || 'the last one'} was customer supplied or had its own source, and that was cleared.` : '';
  const noRate = isBlankOrZeroAmount(after.rate_per_acre.trim()) ? `No usual rate to fill in for ${after.product_name || 'the new product'}. Type its rate per acre or its total.` : '';
  return [supplied, noRate].filter(Boolean).join(' ') || null;
}

function supplierCostDraft(
  row: ChemRow, next: ChemRow, savedRows: ChemRow[], product: PickerProduct | undefined, form: ProductForm | null,
): Partial<ChemRow> | undefined {
  if (row.cost_manually_entered || row.source_vendor_id === next.source_vendor_id) return;
  const original = savedRows.find((saved) => saved.id === row.id && sameJobCostMaterial(row, saved, form));
  const hasDestinationRate = hasSavedDestinationRate(next, savedRows, form);
  if (!original) {
    if (hasDestinationRate && !next.customer_supplied) {
      return { cost_per_unit_cents: row.cost_per_unit_cents || '0', cost_from_catalog: true };
    }
    // A program import can request automatic costing for a product outside the active picker.
    if (!product && row.cost_from_catalog) return;
    if (product?.current_cost == null) return { cost_per_unit_cents: '', cost_from_catalog: false };
    return;
  }
  if (original.source_vendor_id === next.source_vendor_id) {
    return {
      cost_per_unit_cents: original.cost_per_unit_cents,
      catalog_cost_per_line_unit_dollars: original.catalog_cost_per_line_unit_dollars,
      cost_from_catalog: false,
    };
  }
  if (next.customer_supplied) return { cost_from_catalog: false };
  if (original.customer_supplied && !hasDestinationRate) {
    // A saved product can be absent from the active picker. Let the database look up its cost.
    if (!product) return { cost_per_unit_cents: row.cost_per_unit_cents || '0', cost_from_catalog: true };
    return costWhenBillableAgain(original, product, true, { costIsTyped: true, wasSupplied: true });
  }
  return { cost_per_unit_cents: row.cost_per_unit_cents || '0', cost_from_catalog: true };
}

/** A line from a recipe or crop program is costed by save_job at the exact catalog cost, as a picked product is: whole cents per ounce would move $30.00 a gallon to $29.44. */
function importedJobChemical(row: ChemRow, product: Product | undefined, admin: boolean, vendorSourcingOn: boolean): ChemRow {
  const catalogCosts = product?.current_cost != null && chemUnitSizes(row.unit, productStockUnit(product), product.product_form) != null;
  return admin && (vendorSourcingOn || catalogCosts) ? { ...row, cost_from_catalog: true } : row;
}

/** Mirror of the job_chemicals CHEM_PRICE_REQUIRED trigger: $0 on a product with no price for the tier (tier 1 when it is not known yet). A stated $0 is fine. */
function noTierPriceDefect(row: ChemRow, product: Product | undefined, pricingTier: unknown, vendorSourcingOn: boolean): string | null {
  if (row.customer_supplied || !product || parseFloat(row.quantity) === 0 || Number(row.price_per_unit_cents) !== 0) return null;
  if (getStatedTierPriceCents(product, pricingTierOf(pricingTier) ?? 1) != null) return null;
  return `its product has no price for this customer's tier, so it would bill $0 — enter a price, ${vendorSourcingOn ? 'pick Sourced from "Customer"' : 'tick Customer supplied'} if the grower supplied it, or give the product a $0 price if you give it away`;
}

function jobChemicalCarriesMoney(row: ChemRow): boolean {
  const exact = row.catalog_cost_per_line_unit_dollars;
  return (exact != null && !isBlankOrZeroAmount(exact))
    || (parseInt(row.cost_per_unit_cents) || 0) !== 0 || (parseInt(row.price_per_unit_cents) || 0) !== 0;
}

function showsSavedCatalogCost(row: ChemRow): boolean {
  return row.catalog_cost_per_line_unit_dollars != null && !row.cost_from_catalog;
}

/** What the cost box says in place of an amount. */
function jobCostPlaceholder(row: ChemRow): string | undefined {
  if (!row.product_id) return 'Pick a product';
  if (row.cost_from_catalog) return 'Calculated on save';
  return showsSavedCatalogCost(row) ? `${dollarsTextFromCents(row.cost_per_unit_cents)} rounded` : undefined;
}
const jobPricePlaceholder = (row: ChemRow) => (row.product_id ? undefined : 'Pick a product');

/** Locked until there is a product, so picking one never replaces a typed price or cost (Mason, 2026-12-23). */
const moneyLocked = (row: ChemRow, canEdit: boolean) => !canEdit || !row.product_id;
/** Not for a line we do not bill, or a job already billed or called off. */
const estimateHint = (row: ChemRow, status: JobStatus) => (row.customer_supplied || status === 'invoiced' || status === 'cancelled'
  ? undefined : 'An estimate. Each farm is billed its own Firm quote or price level.');

function customerSuppliedLabel(isCrew: boolean, vendorSourcingOn: boolean): string {
  if (isCrew) return 'Customer supplied — apply it without deducting from our inventory';
  return vendorSourcingOn
    ? 'Customer supplied — set by Sourced from: pick "Customer" when the grower supplied it'
    : 'Customer supplied — apply it, but don’t deduct our inventory or bill for this product';
}

async function rereadJobDetailWhenVersionChanges(args: {
  jobId: string;
  isEditable: boolean;
  loaded: Awaited<ReturnType<typeof fetchJobDetailRecord>>;
  before: JobEditVersion | null;
  isCurrentLoad: () => boolean;
  readVersion: () => Promise<JobEditVersion | null>;
}): Promise<{
  loaded: Awaited<ReturnType<typeof fetchJobDetailRecord>>;
  loadedVersion: JobEditVersion | null;
}> {
  let { loaded, before } = args;
  let loadedVersion: JobEditVersion | null = null;
  // Re-read after the select if the edit revision moved while the form loaded. Up to 3 tries;
  // otherwise no version is kept and Save asks for a reload.
  for (let tries = 1; before && !loaded.error && args.isCurrentLoad(); tries++) {
    const after = await args.readVersion();
    if (after && after.rev === before.rev) { loadedVersion = before; break; }
    if (tries >= 3) break;
    before = await args.readVersion();
    loaded = await fetchJobDetailRecord(args.jobId, args.isEditable);
  }
  return { loaded, loadedVersion };
}

const BELOW_COST_NOTICE = {
  // The job's price sets no bill (docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md, P2).
  noPrice: <><strong>No price on this job.</strong> The price here sets no bill: each farm is billed its own Firm quote or price level.</>,
  lowPrice: <><strong>Priced below cost.</strong> This price is under the product&apos;s current catalog cost. It is an estimate: each farm is billed its own Firm quote or price level.</>,
};

/** Shown to admins while the job can still be edited: what billing will do with this line's price. Never blocks the save. */
function costNoticeFor(isAdmin: boolean, status: JobStatus, row: ChemRow, product: Product | undefined): keyof typeof BELOW_COST_NOTICE | 'no_usable_cost' | null {
  const notice = isAdmin && (status === 'scheduled' || status === 'in_progress') ? chemLineCostNotice(row, product) : null;
  if (notice !== 'below_cost') return notice;
  return Number(row.price_per_unit_cents) === 0 ? 'noPrice' : 'lowPrice';
}

/** A line's notes about its price and cost. */
function ChemicalPriceNotices({ isAdmin, isCrew, status, row, product, form, tier }: {
  isAdmin: boolean; isCrew: boolean; status: JobStatus; row: ChemRow; product: Product | undefined; form: ProductForm | null; tier: unknown;
}) {
  const notice = costNoticeFor(isAdmin, status, row, product);
  return (
    <>
      {notice && (
        // It takes the price check's place at $0, so it is read out as that one is. Keyed, so it arrives as new.
        <div key={notice} role={notice === 'noPrice' ? 'status' : undefined} className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            {notice === 'no_usable_cost'
              ? <><strong>No usable cost on file.</strong> The job cannot be invoiced until an admin sets this product&apos;s cost.</>
              : BELOW_COST_NOTICE[notice]}
          </span>
        </div>
      )}
      {/* At $0 there is no price, which its own note has just said: it is not also a price far from the catalog. */}
      <JobChemicalPriceNotice seesPrices={!isCrew && notice !== 'noPrice'} status={status} row={row} product={product} form={form} tier={tier} />
    </>
  );
}

function ChemicalLineWarnings({ rowDefect, hazard, isCrew, rateUnit, unit, totalApplied }: {
  rowDefect?: string;
  hazard?: ChemBillingHazard;
  isCrew: boolean;
  rateUnit: string;
  unit: string;
  totalApplied: number;
}) {
  return (
    <>
      {rowDefect && (
        <div className="flex items-start gap-2 text-sm text-red-800 bg-red-100 border border-red-300 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span><strong>{isCrew ? 'Check this chemical line' : 'This line cannot be saved'}</strong> because {rowDefect}.</span>
        </div>
      )}
      {hazard && !(rowDefect && hazard.reason === 'no_acres') && (
        <div className="flex items-start gap-2 text-sm text-red-800 bg-red-100 border border-red-300 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          {isCrew ? (
            <span><strong>Check the rate and total applied units.</strong> The rate unit ({rateUnit}) and total applied ({totalApplied} {unit}) do not agree.</span>
          ) : (
            <span><strong>This line cannot be saved.</strong> {chemHazardText(hazard, totalApplied, unit)}</span>
          )}
        </div>
      )}
    </>
  );
}

const NO_APPLIED_INFO = { wind_speed: '', wind_direction: '', temperature: '', humidity: '', actual_gallons_applied: '', notes: '' };

export default function JobDetail() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { role, profile } = useAuth();
  const saveJobIdem = useIdempotencyKey('save_job', profile?.id || '');
  // Only the latest attempt keeps its retry key: going back to an older edit applies it again instead of
  // replaying a result that a later edit may have replaced.
  const lastJobSaveScopeRef = useRef<string | null>(null);
  const completeJobIdem = useIdempotencyKey('complete_job', profile?.id || '');
  const startJobIdem = useIdempotencyKey('start_job', profile?.id || '');
  const transferJobIdem = useIdempotencyKey('transfer_job_to_invoice', profile?.id || '');
  // Crew/loader values as last loaded, so a save sends (and checks) only the ones the user changed.
  const savedLoaderRef = useRef({ groundCrewId: '', carrier: '', capacity: '' });
  // The job's edit version as last loaded: save_job refuses the Save if someone else changed the job since.
  const loadedJobVersionRef = useRef<JobEditVersion | null>(null);
  const isNew = id === 'new';
  const otherRep = useOtherRepWarning(isNew || !id ? [] : [id]);
  const isEditable = role === 'admin' || role === 'sales_rep';
  // Cost is admin-only (Mason, 2026-10-15): the server works it out for everyone else's saves.
  const isAdmin = role === 'admin';
  // Mason 2026-11-25 ("Yes, hide them"): crews see payers, never selling prices, fees or the internal memo.
  const isCrew = !isEditable;

  const [loading, setLoading] = useState(!isNew);
  // An admin's job-chemical cost read failed: show a retry panel instead of a cost-less form.
  const [costLoadFailed, setCostLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // Dirty = current form differs from the baseline captured at load/save. This is
  // CONTENT-based (not a ref-flag armed on a timer), so it is immune to render
  // timing and React 18 StrictMode's dev mount→remount double-invoke — a freshly
  // loaded job is never wrongly flagged "unsaved". Baseline is re-captured after
  // every successful save/start/complete (which re-run fetchJob).
  const [isDirty, setIsDirty] = useState(false);
  // Read after an await: an edit typed while a request was in flight must count.
  const isDirtyRef = useRef(isDirty);
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);
  const baselineRef = useRef<string | null>(null);
  // Post-save refetch race guard: fetchJob nulls the baseline BEFORE its network
  // read resolves, and loading stays false on refetches — so any render in that
  // window (the save handler's own state sets, for one) would adopt the STALE
  // pre-refetch form as "clean", leaving isDirty stuck true once fresh rows land.
  // While the guard is up, adoption waits; the settle tick forces one adoption
  // pass on the render that contains the fully-refetched state.
  const baselineSettleGuardRef = useRef(false);
  // Cross-record stale-load guard.
  // WHAT WAS WRONG: `jobs/:id` USED TO carry no `key` prop, so changing only the id did
  // NOT remount this page — the previous job's in-flight loads kept running and installed
  // THEIR record's values into the form now showing a different job, and the next save
  // wrote them to the CURRENT route id.
  // TODAY THE ROUTE IS KEYED: `JobDetailRoute` renders `<JobDetail key={id} />`, so a
  // record change REMOUNTS instead. This ticket is KEPT for the two cases the remount does
  // not cover: two overlapping loads of the SAME job inside one mount, and the direct
  // unkeyed mounts the tests use. See the block at ~1980-2001 for exactly which guards the
  // remount made redundant and which survived it.
  // Every load run takes a generation ticket; a run whose ticket is no longer current
  // installs nothing. This gates the CALL, not the record id, so two overlapping loads of
  // the SAME job are still ordered by ticket.
  const loadGenerationRef = useRef(0);
  // The SECOND, independent operand. The ticket alone orders CALLS but does not bind a
  // call to a RECORD, and several handlers (`handleStart`, `handleComplete`, the save
  // path) `await` an RPC and then call `fetchJob()` from the closure of the render they
  // started on. That call happens NOW, so it mints the CURRENT ticket for the OLD job —
  // a ticket check would certify exactly the write it exists to reject. Comparing the id
  // a fetch was STARTED for against the id the route is on NOW gives two operands with
  // genuinely independent sources, so the pair cannot degenerate into a tautology.
  const routeIdRef = useRef(id);
  // Counts ROUTE COMMITS and nothing else. The mutation handlers below await network work
  // and then write UI/form state — toasts, navigate(), and setIsDirty(false). Those writes
  // are NOT covered by fetchJob's guard, because they happen before fetchJob is ever
  // called: a stale handler resuming after the operator moved to another job marks THAT
  // job clean, and the dirty effect only recomputes on [formSnapshot, loading,
  // baselineSettleTick], so nothing restores it. The operator's unsaved edits then go
  // silently when they navigate away, and the save-before-Start/Complete gates are down.
  // (Codex round 4.)
  //
  // Deliberately NOT loadGenerationRef: that one is also bumped by fetchJob's per-call
  // ticket, so a legitimate concurrent refetch would falsely mark a live handler stale.
  // A route-commit count also distinguishes A -> B -> A, which an id comparison cannot:
  // it bumps twice while the id compares equal to itself.
  const routeEpochRef = useRef(0);
  // Call at the START of a mutation handler, before its first await. The returned
  // predicate reports whether the route is still the one the mutation began on.
  const captureRouteEpoch = useCallback(() => {
    const epoch = routeEpochRef.current;
    return () => routeEpochRef.current === epoch;
  }, []);
  const [baselineSettleTick, setBaselineSettleTick] = useState(0);
  // Lets the navigate() right after a successful save past the prompt (see useUnsavedChanges).
  const skipUnsavedPromptRef = useRef(false);
  const blocker = useUnsavedChanges(isDirty, skipUnsavedPromptRef);

  // Lookup data
  const [customers, setCustomers] = useState<JobCustomer[]>([]);
  // The customers list has been read (or failed): only then is a customer missing from it read by id.
  const [customersLookupDone, setCustomersLookupDone] = useState(false);
  const [allFields, setAllFields] = useState<Field[]>([]);
  // The field picker and manual field selector derive billable acres from this
  // lookup. Keep those entry points closed until the lookup has succeeded so
  // neither can fall back to legacy total_acres while it is unavailable.
  const [fieldsLookupReady, setFieldsLookupReady] = useState(false);
  const [allProducts, setAllProducts] = useState<PickerProduct[]>([]);
  // Which of the customers/fields/products lists failed to load (Goal 4). While any
  // did, editing and saving are closed: those lists pick the customer, size the
  // fields and price the chemicals, and an empty one must never pass for "none".
  const [lookupLoadFailures, setLookupLoadFailures] = useState<string[]>([]);
  // True until the newest lookup load has finished: a job edited or saved before its
  // customer, field and product lists arrive would use partial reference data (Luna, #1017).
  const [lookupsLoading, setLookupsLoading] = useState(true);
  const [vehicles, setVehicles] = useState<JobVehicle[]>([]);
  const [applicators, setApplicators] = useState<Profile[]>([]);
  // Goes up when a pass is changed or added in a correction, so the tank flags are read again.
  const [fieldWorkVersion, setFieldWorkVersion] = useState(0);
  // Staff-held license rows per profile (B5 license gates)
  const [licensesByProfile, setLicensesByProfile] = useState<Record<string, { expiry_date: string; is_active: boolean }[]>>({});
  const [recipes, setRecipes] = useState<BlendRecipe[]>([]);

  // Job form
  const [jobNumber, setJobNumber] = useState('');
  const [status, setStatus] = useState<JobStatus>('scheduled');
  /** Field work was read with another status, or another answer to "was anything sprayed", than this page loaded. Nothing here follows it: the page waits for a reload. */
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  // Field work closed with nothing sprayed: there is nobody to tell. A correction can set the mark or take it off.
  const [endedUnsprayed, setEndedUnsprayed] = useState(false);
  /** The job, status and mark this page stands for, known at once and not after the next render: set by its own load and by this person's own write. */
  const standsForRef = useRef<{ id: string; status: string; endedUnsprayed: boolean } | null>(null);
  const onJobWritten: JobWritten = (jobId, now, unsprayed) => {
    const stands = standsForRef.current;
    if (stands?.id !== jobId) return;
    standsForRef.current = { id: jobId, status: now, endedUnsprayed: unsprayed ?? stands.endedUnsprayed };
    setStatus(now);
    setEndedUnsprayed(standsForRef.current.endedUnsprayed);
  };
  const onJobRead: JobRead = (jobId, now, unsprayed) => {
    const stands = standsForRef.current;
    if (stands?.id === jobId && (stands.status !== now || (unsprayed !== undefined && stands.endedUnsprayed !== unsprayed))) setChangedElsewhere(true);
  };
  // #2188: a job removed with Delete Jobs (soft delete) opens read-only, marked deleted.
  const [deletedAt, setDeletedAt] = useState<string | null>(null);
  // #23: pre-fill the customer when arriving from a customer page
  // (/jobs/new?customer_id=…). Only for a NEW job; existing jobs load their own
  // customer in fetchJob. A stale/bogus id simply renders as no selection.
  const [customerId, setCustomerId] = useState(() => (isNew ? (searchParams.get('customer_id') ?? '') : ''));
  // Read after an await: lines priced for one customer's tier must not land on another's job.
  // The job's pricing tier. The customers list holds active customers only, so a job whose customer
  // is not on it (an inactive customer) reads that customer by id. Until the tier is known, products
  // are not priced: tier 1 is never assumed for a customer whose row did not load.
  const listedCustomerTier = customers.find((c) => c.id === customerId)?.assigned_tier;
  const [unlistedCustomerTier, setUnlistedCustomerTier] = useState<{ customerId: string; tier: number | null } | null>(null);
  useEffect(() => {
    if (!isEditable || !customersLookupDone || !customerId || listedCustomerTier != null) return;
    let cancelled = false;
    (async () => {
      let tier: number | null = null;
      try {
        const { data, error } = await supabase.from('customers').select('id, assigned_tier').eq('id', customerId).maybeSingle();
        if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_job_customer_tier' } });
        else tier = data?.assigned_tier ?? null;
      } catch (err) {
        Sentry.captureException(toSentryError(err), { tags: { source: 'fetch', action: 'load_job_customer_tier' } });
      }
      if (!cancelled) setUnlistedCustomerTier({ customerId, tier });
    })();
    return () => { cancelled = true; };
  }, [customersLookupDone, customerId, listedCustomerTier, isEditable]);
  const customerPricingTier = listedCustomerTier
    ?? (unlistedCustomerTier?.customerId === customerId ? unlistedCustomerTier.tier : null);
  // The tier to price products at, or null (with a message) when it is not known.
  const requirePricingTier = (): 1 | 2 | 3 | null => {
    if (customerPricingTier === 1 || customerPricingTier === 2 || customerPricingTier === 3) return customerPricingTier;
    const tierReadFinished = listedCustomerTier != null || unlistedCustomerTier?.customerId === customerId;
    toast('error', !customerId
      ? 'Select a customer first: products are priced at the customer\'s tier.'
      : tierReadFinished
        ? "This job's customer could not be loaded, so products cannot be priced. Refresh the page and try again."
        : "This job's customer is still loading. Try again in a moment.");
    return null;
  };
  const [jobDate, setJobDate] = useState(todayInBusinessTz);
  // The day the job was started (Central), which its spray record is filed under; jobDate is only the day it was planned for.
  // An older record can have another day, so the notice after spraying asks the server for each farm's own (preview_job_post_notice).
  const [sprayedDay, setSprayedDay] = useState<string | null>(null);
  // The harvest wait counts from the last of the planned day, the start day and the last pass logged, so it never ends too soon.
  const { lastPassLogged, onPassesRead } = useLastPassDay(isNew ? undefined : id, status);
  const harvestWaitFrom = [jobDate, sprayedDay ?? '', lastPassLogged ?? ''].sort()[2];
  const [scheduledTime, setScheduledTime] = useState('');
  const [applicatorId, setApplicatorId] = useState('');
  // Scheduling fields (Locations tab)
  const [callDate, setCallDate] = useState('');
  const [dateProposed, setDateProposed] = useState('');
  const [timeProposed, setTimeProposed] = useState('');
  const [scheduleDate, setScheduleDate] = useState('');
  const [dateExpires, setDateExpires] = useState('');
  const [consultantId, setConsultantId] = useState('');
  // Field-app parity #6: ground crew (a filterable job attribute). Persisted via
  // a direct .update() after save_job — NOT through the save_job payload, since
  // that RPC's 6-arg contract is frozen and does not handle ground_crew_id.
  const [groundCrewId, setGroundCrewId] = useState('');
  const [groundCrews, setGroundCrews] = useState<{ id: string; name: string }[]>([]);
  // Memo fields
  const [loaderComment, setLoaderComment] = useState('');
  const [additionalInfo, setAdditionalInfo] = useState('');
  const [internalMemo, setInternalMemo] = useState('');
  // Field-app parity #10: loader-worksheet inputs. carrierRateGpa = gallons of
  // carrier (water) per acre → spray volume = total acres × this. tankCapacity =
  // optional per-job capacity override (blank = use the assigned vehicle's). Both
  // persisted via the direct .update() after save_job (frozen RPC contract).
  const [carrierRateGpa, setCarrierRateGpa] = useState('');
  const [carrierRateOrigin, setCarrierRateOrigin] = useState<CarrierRateOrigin>(null);
  const carrierRateAutoFilledRef = useRef(false);
  // A vehicle just chosen, whose normal rate is still to be offered, with the hand-edit count of the rate at the choice.
  const [rateOffer, setRateOffer] = useState<{ vehicleId: string; rateEdits: number } | null>(null);
  // Bumped on every hand edit, so a rig-default reply that arrives after the user typed (or cleared) never overwrites it.
  const carrierRateEditCountRef = useRef(0);
  const carrierRateValueRef = useLatestRef(carrierRateGpa);
  // The rig the last service pick filled in (null once the user picks or clears a rig by hand):
  // a later service pick may replace it, exactly as it may fill an empty rig.
  const serviceFilledRigRef = useRef<string | null>(null);
  // A service pick still to fill the rig, with the hand-edit count of the carrier rate at the pick.
  // It outlives a failed lookup, so Try again finishes it, and ends when the user picks or clears a rig by hand.
  const [serviceRigFill, setServiceRigFill] = useState<{ rateEdits: number } | null>(null);
  const [tankCapacity, setTankCapacity] = useState('');
  // The vessel selection is convenience UI only. The persisted job value remains
  // loader_tank_capacity, so a reloaded job intentionally starts at Assigned vehicle.
  const [loaderVesselId, setLoaderVesselId] = useState(ASSIGNED_VEHICLE_VESSEL_VALUE);
  // #10: the assigned vehicle's capacity from the SAVED job embed — survives even
  // when that vehicle is inactive (the active-only `vehicles` lookup wouldn't carry
  // it), so the loader worksheet doesn't false-trip the "enter capacity" state.
  const [savedVehicleCapacity, setSavedVehicleCapacity] = useState<{ name: string | null; gallons: number | null; unit: string | null } | null>(null);
  // The vehicle_id SAVED on the job (distinct from the editable `vehicleId`). The
  // inactive-vehicle capacity fallback only applies while the chosen vehicle still
  // equals this — switching to another vehicle drops the saved-embed fallback.
  const [savedJobVehicleId, setSavedJobVehicleId] = useState<string | null>(null);
  // #10: Loader Worksheet print in progress.
  const [printingLoader, setPrintingLoader] = useState(false);
  const [loaderDisplayMode, setLoaderDisplayMode] = useState<LoaderWorksheetDisplayMode>('individual');
  // The applicator currently saved on the job — the license gate only fires on a CHANGE
  const [savedApplicatorId, setSavedApplicatorId] = useState<string | null>(null);
  // U12: mirrors savedApplicatorId — lets performSave detect a RESCHEDULE
  // (job_date changed while the same applicator stays assigned) so the
  // assigned applicator can be notified.
  const [savedJobDate, setSavedJobDate] = useState<string | null>(null);
  // U12 Codex R3 #2: true when the CURRENT applicator holds an ACTIVE
  // ('dispatched') job_location_dispatches row on this job. The assignment-
  // unification migration authorizes such a dispatchee to start/complete the
  // job server-side — this state lets the Start/Complete buttons show for them
  // (previously only the legacy jobs.applicator_id assignee saw them).
  const [hasActiveDispatch, setHasActiveDispatch] = useState(false);
  const [showLicenseOverrideConfirm, setShowLicenseOverrideConfirm] = useState(false);
  const assignIdem = useIdempotencyKey('assign_job_applicator', profile?.id || '');
  const lastAssignScopeRef = useRef<string | null>(null);
  // U13 (#15-21/#111): job-scoped Dispatch Locations wizard.
  const [dispatchWizardOpen, setDispatchWizardOpen] = useState(false);
  const [dispatchWizardLocations, setDispatchWizardLocations] = useState<DispatchLocation[]>([]);
  const [dispatchWizardLoading, setDispatchWizardLoading] = useState(false);
  // B3: WPS pre-application notice PDF
  const [printingWps, setPrintingWps] = useState(false);
  // Applicator-sheet packet options (format, maps, history, hand-fill blocks).
  const [printOptionsOpen, setPrintOptionsOpen] = useState(false);
  const [generatingSheet, setGeneratingSheet] = useState<ApplicatorSheetFormat | null>(null);
  // #11: Chemical Application Report (per-job chemical-centric PDF) print in progress.
  const [generatingChemReport, setGeneratingChemReport] = useState(false);
  const reportFarm = useReportFarmChoice();
  // Field-app parity #40: per-job customer pre-notification log + send action.
  // The send stays off until the log was SUCCESSFULLY read: a failed read must never look like "nobody was told yet". Admins and
  // sales reps only, as the log's row security (it carries co-billed customers' emails).
  const noticeLog = useJobNoticeLog(!isNew && id && isEditable ? id : null);
  const { rows: jobNotifications, loading: loadingNotifications, loaded: notificationsLoaded, failed: notificationsLoadError, read: loadJobNotifications } = noticeLog;
  const [sendingPreNotice, setSendingPreNotice] = useState(false);
  /** The window before the notice goes out: exactly the list and the words the person says yes to. */
  const [askedPreNotice, setAskedPreNotice] = useState<(PreNoticeSeen & { changed: string }) | null>(null);
  const { getKey: getPreNoticeKey, resetKey: resetPreNoticeKey } = useIdempotencyKey('record_job_pre_notifications', profile?.id || '');
  // #40 MED: how many pre-notifications have ALREADY been confirmed 'sent' for this
  // job. > 0 means a click is a RE-SEND — relabel the control + warn in the confirm
  // modal that confirming notifies those customers a SECOND time (a stray double
  // click should NOT silently re-notify; only an explicit, informed confirm proceeds).
  const preSendCopy = describePreNotificationSend(countSentPreNotifications(jobNotifications));
  // The try the next Send finishes: its key, the list it stands on, and whether an email may have left under it.
  const preTry = useRef<{ key: string; ref: string; emailed: boolean } | null>(null);
  const silentPreKeys = useRef<string[]>([]);
  const preOwed = useRef<OwedMark[]>([]);
  const retirePreTry = useCallback(() => {
    if (preTry.current && !preTry.current.emailed) silentPreKeys.current.push(preTry.current.key);
    preTry.current = null;
    resetPreNoticeKey();
  }, [resetPreNoticeKey]);
  const pageOpen = useRef(false);
  const changedElsewhereRef = useLatestRef(changedElsewhere);
  const statusRef = useLatestRef<string>(status);
  useLayoutEffect(() => {
    pageOpen.current = true;
    return () => { pageOpen.current = false; };
  }, []);
  // Field-app parity #41: the notice after spraying, shared with the job's invoice (useJobPostNotice). The re-send count is over
  // 'post' rows, so a pre send never relabels the post control (or v.v.).
  const jobChangedNoNotice = (quiet = false) => {
    setChangedElsewhere(true);
    if (!quiet) toast('error', 'Nothing was sent. This job changed while you had it open: reload the page, then send the notice.');
  };
  const postNotice = useJobPostNotice({
    jobId: isNew || !id ? null : id,
    place: id ?? '',
    log: noticeLog,
    readGround: async () => {
      const job = await readNoticeJob(id!);
      return jobTakesNotice(job) ? noticeGroundOf(job) : jobChangedNoNotice;
    },
    refusal: () => (isDirty ? 'Save the job before sending a post-notification — it must match the saved record.' : null),
    lastCheck: async () => (!isBatchJob || await savedJobStillShown(id!, { jobDate, customerId }) ? null : jobChangedNoNotice),
  });
  const { close: closePostNotice } = postNotice;
  const postSendCopy = describeJobNoticeSend({ jobNumber: postNotice.asking?.jobNumber ?? jobNumber, farms: postNotice.asking?.farms ?? [], rows: postNotice.asking?.rows ?? jobNotifications, open: postNotice.open });

  /**
   * Who would be told now and who was told before, read together. Null when nothing may be sent, and then the person is told why.
   * emailed: some of the try at hand is already out.
   */
  const lookAtPreNotice = async (emailed = preTry.current?.emailed === true): Promise<PreNoticeSeen | null> => {
    try {
      const [list, rows] = await Promise.all([readPreNoticeList(id!, emailed), loadJobNotifications(true)]);
      if (!pageOpen.current) return null;
      const ref = preNoticeRef(list);
      // A try for another list can never be finished, so its key goes now (contract, Screen).
      if (preTry.current && preTry.current.ref !== ref) retirePreTry();
      if (!rows || list.farms.length === 0) {
        toast('error', rows ? preNoticeNobodyWords(list, emailed) : `We couldn't check previous notices, so nothing ${emailed ? 'more ' : ''}was sent. Try again.`);
        return null;
      }
      const words = preNoticeWords({ jobNumber, list, rows, today: todayInBusinessTz(), openKey: preTry.current?.key ?? null, silentKeys: silentPreKeys.current });
      return { list, ref, log: preNoticeLogState(rows), words };
    } catch (err) {
      if (pageOpen.current) toast('error', err instanceof NoticeUnread ? err.message : 'Failed to send pre-notification');
      Sentry.captureException(toSentryError(err instanceof NoticeUnread ? err.reason : err), { extra: { context: 'check_pre_notification', jobId: id } });
      return null;
    }
  };

  // Codex #40 P2 (save-first): the server works from the SAVED job, so an unsaved edit would not be in the notice.
  const preNoticeNeedsSave = () => {
    if (isDirtyRef.current) toast('error', 'Save the job before sending a pre-notification — it must match the saved record.');
    return isDirtyRef.current;
  };
  /** Asked again after each wait of Send: the person may have left, and the field work on this page may have closed the job. */
  const preNoticeMustStop = (emailed: boolean) => {
    if (!pageOpen.current) toast('error', `Job ${jobNumber}: ${emailed ? 'the rest of the notice' : 'the notice'} was not sent. Open the job and check the list before you send it again.`);
    else if (!['scheduled', 'in_progress'].includes(standsForRef.current?.status ?? statusRef.current)) toast('error', PRE_NOTICE_TOO_LATE);
    else if (changedElsewhereRef.current) toast('error', `The job was changed somewhere else, so ${emailed ? 'the rest of the notice' : 'the notice'} was not sent. Reload the job and check the list.`);
    else return preNoticeNeedsSave();
    return true;
  };

  /** The button: read the list, then ask. */
  const openPreNotice = async () => {
    if (isNew || !id || preNoticeNeedsSave()) return;
    setSendingPreNotice(true);
    await markOwed(preOwed, profile?.id, (error) => Sentry.captureException(toSentryError(error), { extra: { context: 'mark_pre_notification_sent', jobId: id } }));
    const seen = await lookAtPreNotice();
    if (seen) setAskedPreNotice({ ...seen, changed: '' });
    setSendingPreNotice(false);
  };

  // Send the before-spraying notice to the farms the server names. Flow: (0) read the list and the log again; anything that is not
  // what the window showed opens a fresh window instead; (1) record the per-recipient log via the SECURITY DEFINER RPC (EVERY row
  // starts 'failed') and compare what it saved with what was confirmed, before the first email; (2) for each recipient WITH an
  // email, send through the gated send-email edge fn using the OWNER-EDITABLE template and the job's SAVED day, then confirm the
  // row -> 'sent' ONLY on a successful send (so the log never shows 'Sent' for an email that didn't leave). The outbound
  // idempotency key is the DETERMINISTIC per-recipient key the RPC returns, so a retry de-dupes at the edge. The action key is
  // kept after an uncertain failure, so a retry finishes the same try, and retired after a definite "not this list".
  const handleSendPreNotification = async (confirmed: PreNoticeSeen) => {
    if (isNew || !id || preNoticeNeedsSave()) return;
    setSendingPreNotice(true);
    const emailedBefore = preTry.current?.emailed === true;
    /** Nothing goes out on this yes: the person sees the new list and says yes again. */
    const askAgain = async (what: Parameters<typeof preNoticeChangedWords>[0], now?: PreNoticeSeen | null) => {
      const seen = now === undefined ? await lookAtPreNotice(emailedBefore) : now;
      if (!seen && pageOpen.current) return; // told why already
      if (!preNoticeMustStop(emailedBefore) && seen) setAskedPreNotice({ ...seen, changed: preNoticeChangedWords(what, emailedBefore) });
    };
    try {
      const seen = await lookAtPreNotice();
      if (!seen || seen.ref !== confirmed.ref || seen.log !== confirmed.log || seen.words !== confirmed.words) {
        await askAgain(seen && seen.ref === confirmed.ref ? 'other' : 'farms', seen);
        return;
      }
      // Resolve the editable template (criterion #5). ABORT on a failed read — a
      // null-on-error would silently fall back to the hard-coded default and email
      // the WRONG (not owner-edited) wording to the customer (Codex #40 P2). A
      // genuinely-absent row (no error, data null) correctly uses the default.
      const { data: tplRow, error: tplErr } = await within(READ_LIMIT_MS, supabase
        .from('app_settings')
        .select('setting_value')
        .eq('setting_key', 'pre_application_notice_template')
        .maybeSingle(), () => new Error(`Could not load the pre-notification message in time, so nothing ${emailedBefore ? 'more ' : ''}was sent. Try again.`));
      if (tplErr) throw new Error(`Could not load the pre-notification message: ${tplErr.message}`);
      const template = parsePreNotificationTemplate((tplRow as { setting_value?: string } | null)?.setting_value ?? null);

      // 1) Record the per-recipient log (admin/sales only; resolves recipients).
      if (preNoticeMustStop(emailedBefore)) return;
      const key = getPreNoticeKey();
      const thisTry = preTry.current ??= { key, ref: seen.ref, emailed: false };
      const logText = preNoticeLogText(jobNumber, seen.list, template);
      // No answer in time leaves the key in place: the next press finishes this same try.
      const rpcRes = await within(RECORD_LIMIT_MS, supabase.rpc('record_job_pre_notifications', {
        p_job_id: id,
        p_subject: logText.subject,
        p_message: logText.message,
        p_performed_by: profile?.id ?? undefined,
        p_idempotency_key: key,
      }), () => new Error(`The server did not answer in time, so no ${emailedBefore ? 'other ' : ''}email was sent. Try again.`));
      // Throw the RPC error FIRST so the machine-readable code (INSUFFICIENT_ROLE /
      // JOB_NOT_PRE_NOTIFIABLE) reaches the hasRpcCode branches below — asserting a
      // null data on a raise would otherwise swallow it as a generic no-data error
      // (Codex #40 re-review P2).
      if (rpcRes.error) throw rpcRes.error;
      const result = assertRpcResult<{
        success: boolean;
        /** The job's date the server used. An older database does not give it. */
        job_date?: string | null;
        recipients_with_email: number;
        recipients_without_email: number;
        recipients: Array<{
          notification_id: string;
          customer_id: string;
          farm_name: string | null;
          email: string | null;
          has_email: boolean;
          email_idempotency_key: string | null;
        }>;
      }>(rpcRes.data, 'record_job_pre_notifications');
      // A repeated try answers with its first list and date, so the list itself, with its warnings, is asked for once more.
      const listNow = savedAsConfirmed(result, seen.list) ? await readPreNoticeList(id, emailedBefore) : null;
      if (!listNow || JSON.stringify(listNow) !== JSON.stringify(seen.list)) {
        const onlyWarnings = listNow !== null && preNoticeRef(listNow) === seen.ref;
        if (!onlyWarnings) retirePreTry();
        await askAgain(onlyWarnings ? 'other' : 'farms');
        return;
      }
      if (preNoticeMustStop(emailedBefore)) return;

      // 2) Send the actual email to each recipient WITH an email; confirm -> 'sent'
      // only on success.
      let emailedOk = 0;
      let emailErr = 0;
      let notRecorded = 0;
      let unclear = 0;
      let pageOff: string | null = null;
      let stopped: Awaited<ReturnType<typeof preNoticeStopNow>> = null;
      for (const r of result.recipients) {
        if (!r.has_email || !r.email) continue;
        // The list was read right before the first email; before each later one it is read again.
        // Leaving the page does not stop it: the person said yes to this list, and the try cannot be picked up again from a new page.
        if (emailedOk + emailErr + notRecorded + unclear > 0) stopped = await preNoticeStopNow(id, seen.list);
        if (stopped) break;
        if (!r.email_idempotency_key) {
          // codex-driven hunt cycle 7 — fail-closed (matches FieldApplicationInvoice):
          // a recipient WITH an email must carry a deterministic edge idempotency key.
          // Without one, SKIP (logged 'failed') rather than send with no key — a retry
          // would otherwise double-send this customer's pre-application notice.
          emailErr += 1;
          Sentry.captureMessage('job pre-notification recipient missing email_idempotency_key', { level: 'warning', extra: { jobId: id, customerId: r.customer_id } });
          continue;
        }
        let out: OwedMark | null = null;
        try {
          const rendered = renderPreNotification(template, {
            customer: r.farm_name ?? 'Customer',
            jobNumber,
            jobDate: seen.list.jobDate,
          });
          const payload = buildPreNotificationEmailPayload({
            customerEmail: r.email,
            customerId: r.customer_id,
            jobId: id,
            subject: rendered.subject,
            body: rendered.body,
          });
          // Deterministic edge idempotency key from the RPC (NOT Date.now()): a
          // retry reuses it so the edge fn de-dupes the same recipient's send.
          // Guaranteed present by the fail-closed guard above.
          payload.idempotency_key = r.email_idempotency_key;
          thisTry.emailed = true;
          // Sent by an earlier press: what it said then is not known here, so the log keeps the text it was saved with.
          const wentBefore = (await emailInTime(payload)).deduplicated === true;
          // Flip THIS row failed -> sent now that the email actually went out, and
          // store the EXACT per-recipient text that was emailed so the audit row
          // matches what the (co-billed) customer received.
          const known = preOwed.current.find((one) => one.notificationId === r.notification_id);
          preOwed.current = preOwed.current.filter((one) => one !== known);
          out = { notificationId: r.notification_id, text: wentBefore ? known?.text ?? null : rendered };
          await markSent(out.notificationId, out.text, profile?.id);
          emailedOk += 1;
        } catch (sendErr) {
          pageOff ??= pageRefusal(sendErr);
          // The row stays 'failed' until it is marked. Keep the action key so a retry de-dupes.
          if (out) {
            notRecorded += 1;
            preOwed.current.push(out);
          } else if (sendErr instanceof EmailUnconfirmedError) unclear += 1;
          else emailErr += 1;
          Sentry.captureException(toSentryError(sendErr), { extra: { context: 'send_pre_notification_email', jobId: id, customerId: r.customer_id } });
        }
      }

      if (profile) {
        logActivity({ event: 'job_pre_notification_sent', description: `Pre-application notice for job ${jobNumber}: ${result.recipients_with_email} recipient(s) with email, ${emailedOk + notRecorded} emailed`, performedBy: profile.id, entityType: 'job', entityId: id });
      }

      const noEmail = result.recipients_without_email;
      // The result still matters after the person moved on; then it says which job it is about.
      const about = pageOpen.current ? '' : `Job ${jobNumber}: `;
      if (stopped || emailErr + notRecorded + unclear > 0) {
        if (stopped?.over) retirePreTry(); // its list can never be finished
        // Otherwise do NOT reset the key — a retry reuses it so already-sent recipients
        // de-dupe at the edge and aren't emailed twice.
        // #40 LOW: include the no-email count (co-billed recipients recorded
        // 'failed' for lack of an address), mirroring the success-branch wording —
        // otherwise they're silently under-reported.
        const noEmailSuffix = noEmail > 0 ? ` ${noEmail} had no email on file.` : '';
        toast('error', `${about}${sendCounts(emailedOk, emailErr, notRecorded, unclear)}${noEmailSuffix} ${pageOff ?? (about ? `${stopped ? 'The rest was not sent. ' : ''}Open the job and check the list before you send it again.` : stopped?.words ?? sendAgainWords(emailErr, unclear))}`);
      } else if (emailedOk === 0) {
        // No email actually went out (every farm on the list lacks an email on
        // file). Surface this as a warning — NOT a "sent" success — so the user
        // doesn't believe the customer was notified (Codex #40 P3). Reset the key:
        // there is nothing to retry-dedupe (no send succeeded), and the recorded
        // 'failed' rows already show who had no email.
        retirePreTry();
        toast('error', `${about}No email sent — ${noEmail} farm(s) on the list have no email on file. Add an email and try again.`);
      } else {
        // Clean success — reset the key so the NEXT distinct action gets a fresh
        // key. The guard against an ACCIDENTAL duplicate is the warning modal (#40
        // MED): a re-send is relabelled + warns "will notify a second time" and only
        // proceeds on an explicit "Re-send Anyway" click. Keeping the key stable here
        // would instead make a DELIBERATE re-send silently de-dupe at the edge (no
        // email sent) while the UI reports success (Codex #40-fix P2) — so reset it
        // and let the modal, not the key, prevent the unintended re-fire.
        retirePreTry();
        if (noEmail > 0) {
          toast('success', `${about}Pre-notification sent to ${emailedOk} customer(s). ${noEmail} had no email on file (logged as failed).`);
        } else {
          toast('success', `${about}Pre-notification sent to ${emailedOk} customer(s).`);
        }
      }
      await loadJobNotifications();
    } catch (err) {
      const over = preNoticeTryIsOver(err);
      if (over) {
        retirePreTry();
        await askAgain(over);
        return;
      }
      // Keep the key so a retry de-dupes the recorded log on the same intent.
      if (!pageOpen.current) preNoticeMustStop(emailedBefore); // names the job
      else toast('error', preNoticeRefusal(err) ?? (err instanceof Error ? err.message : 'Failed to send pre-notification'));
      Sentry.captureException(toSentryError(err instanceof NoticeUnread ? err.reason : err), { extra: { context: 'send_pre_notification', jobId: id } });
    } finally {
      setSendingPreNotice(false);
    }
  };

  const [wpsToCheck, setWpsToCheck] = useState<{ jobId: string | undefined; files: number } | null>(null);
  const markWpsPrinted = async () => {
    // Stamp the printed status (ChemMan "Printed" column) + who printed it.
    // Best-effort: a failed stamp must not block the already-generated PDF.
    if (!isNew && id) {
      try { await stampJobPrinted(id); } catch { /* non-blocking */ }
    }
    if (profile) logActivity({ event: 'wps_notice_printed', description: `WPS pre-application notice generated for job ${jobNumber}`, performedBy: profile.id, entityType: 'job', entityId: id });
  };
  /** A farm that pays for what was sprayed can be one this page has no row for, so the server is asked too. */
  const moreNoticeFarms = () => (!id || deletedAt !== null || status === 'cancelled' ? NO_MORE_FARMS : officeNoticeFarms(id, status));

  /** The office only (Mason, 2027-01-01). */
  const handleWpsNotice = async () => {
    // #5: the notice is built from current form state, so it MUST reflect the saved
    // job. Block while there are unsaved edits — the printed REI/PHI, fields, products
    // and applicator must match the persisted record, not in-progress form values.
    if (!canGenerateWpsNotice({ isDirty })) {
      toast('error', 'Save the job before printing the WPS notice — it must match the saved record.');
      return;
    }
    const notRead = [...payersLoadingFields, ...payersNotReadFields];
    if (notRead.length > 0) {
      toast('error', `The billing split for ${notRead.join(', ')} is not loaded, so the WPS notice could miss a farm. Try again when it is.`);
      return;
    }
    setPrintingWps(true);
    try {
      const more = await moreNoticeFarms();
      if (more.refusal !== null) {
        toast('error', more.refusal);
        return;
      }
      // Pull label fields for EVERY product on the job, INCLUDING any since-
      // deactivated ones — allProducts is is_active=true only, so a historical or
      // scheduled job with a retired product would otherwise print a notice missing
      // its EPA reg / signal word / REI / PHI (Codex 2026-06-13 finding 2).
      const wpsPids = chemRows.filter((c) => c.product_id).map((c) => c.product_id);
      const labelById = new Map<string, { product_name: string; epa_registration: string | null; signal_word: string | null; rei_hours: number | null; phi_days: number | null }>();
      if (wpsPids.length > 0) {
        const { data: lp, error: lpErr } = await supabase
          .from('products_crew')
          .select('id, product_name, epa_registration, signal_word, rei_hours, phi_days')
          .in('id', wpsPids);
        // A WPS notice is a compliance document — never print it with missing label
        // data. Supabase returns { data:null, error } without throwing, so abort the
        // PDF on a failed lookup, or if any job product has no label row at all
        // (Codex 2026-06-13 round-3 finding 1).
        if (lpErr || !lp) {
          toast('error', 'Could not load product label data — try again before printing the WPS notice.');
          setPrintingWps(false);
          return;
        }
        (lp as Array<{ id: string; product_name: string; epa_registration: string | null; signal_word: string | null; rei_hours: number | null; phi_days: number | null }>).forEach((p) => labelById.set(p.id, p));
        const missingLabel = wpsPids.filter((pid) => !labelById.has(pid));
        if (missingLabel.length > 0) {
          toast('error', 'Some products on this job have no label data on file — the WPS notice cannot be completed.');
          setPrintingWps(false);
          return;
        }
        // KI-195: a sprayed job prints the EPA number it kept (a failed read lands in the catch below).
        if (!isNew && id) await applyKeptEpa(id, labelById, isEditable);
      }
      // The customer list can lack a payer whose name came with the job.
      const farmName = (farmId: string) => customers.find((c) => c.id === farmId)?.farm_name ?? more.nameOf(farmId) ?? shareRows.find((s) => s.customer_id === farmId && s.payerLabel)?.payerLabel?.replace(/ \(inactive\)$/, '');
      const farms = wpsNoticeCopies(fieldRows.filter((f) => f.field_id).map((f) => {
        const fld = allFields.find((af) => af.id === f.field_id);
        const payerIds = shareRows.filter((s) => s.field_id === f.field_id).map((s) => s.customer_id);
        return {
          id: f.field_id,
          ownerId: fld?.customer_id ?? null,
          payerIds: [...payerIds, ...more.farmsOf(f.field_id, shareRows.some((s) => s.field_id === f.field_id && !s.owner_filled_in))],
          line: { field_name: fld?.field_name || 'Field', county: fld?.county || null, state: fld?.state || null, acres: parseFloat(f.acres_to_treat) || 0 },
        };
      }), customerId, farmName);
      const { named, refusal } = wpsNamedCopies(farms);
      if (refusal) {
        toast('error', refusal);
        return;
      }
      await generateWpsNoticePdf({
        job_number: jobNumber || 'draft',
        farms: named,
        application_date: jobDate,
        scheduled_time: scheduledTime || null,
        applicator_name: applicators.find((a) => a.id === applicatorId)?.full_name || null,
        products: chemRows
          .filter((c) => c.product_id)
          .map((c) => {
            const p = labelById.get(c.product_id);
            return {
              product_name: p?.product_name || c.product_name || 'Product',
              epa_registration: p?.epa_registration || null,
              signal_word: p?.signal_word || null,
              rei_hours: p?.rei_hours ?? null,
              phi_days: p?.phi_days ?? null,
              rate_per_acre: parseFloat(c.rate_per_acre) || null,
              rate_unit: c.rate_unit || null,
            };
          }),
      });
      // Several files: the browser can hold some back, and only the person sees which ones arrived.
      if (farms.length > 1) setWpsToCheck({ jobId: id, files: farms.length });
      else await markWpsPrinted();
    } catch (err) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'wps_notice_pdf' } });
      toast('error', 'Failed to generate WPS notice');
    } finally {
      setPrintingWps(false);
    }
  };

  // Shared builder: assemble the SHARED ApplicatorSheetData from current (saved)
  // form state. Used by BOTH the Applicator Field Sheet (#9) and the Chemical
  // Application Report (#11) so their products, rates, totals and gal/lb
  // conversions are byte-identical for the same job. Returns null on a failed
  // product-label lookup (caller toasts + aborts). Caller must have already
  // verified the job is saved (not dirty).
  // `strict` (default) = COMPLIANCE mode (#11 chemical report): billed customers are
  // resolved via the SECURITY DEFINER RPC and an incomplete resolution stops the
  // report. A finished batch field sheet can label unverified payers. Ordinary
  // crew sheets and office sheets keep their existing payer rules.
  const buildSheetDataFromState = async (strict = true, includeBatch = true): Promise<ApplicatorSheetData | null> => {
    // Pull REI/PHI/EPA/product_form for EVERY product on the job, including any
    // since-deactivated ones (allProducts is is_active=true only) — mirrors the
    // WPS-notice label fetch so a retired product still prints its compliance data.
    const finished = status === 'completed' || status === 'invoiced';
    const { sprayed, filedApplication } = !isNew && id
      ? await readFiledSpray(id, { office: !isCrew, finished, includeBatch, withApplication: strict })
      : { sprayed: null, filedApplication: undefined };
    const pids = sprayed?.batch ? [] : [...new Set(chemRows.map((c) => c.product_id).filter(Boolean))];
    const labelById = new Map<string, { rei_hours: number | null; phi_days: number | null; epa_registration: string | null; product_form: ProductForm | null }>();
    if (pids.length > 0) {
      const { data: lp, error: lpErr } = await supabase
        .from('products_crew')
        .select('id, rei_hours, phi_days, epa_registration, product_form')
        .in('id', pids);
      if (lpErr || !lp) return null;
      (lp as Array<{ id: string; rei_hours: number | null; phi_days: number | null; epa_registration: string | null; product_form: string | null }>).forEach((p) => {
        const form = asProductForm(p.product_form);
        labelById.set(p.id, { rei_hours: p.rei_hours, phi_days: p.phi_days, epa_registration: p.epa_registration, product_form: form });
      });
      // A short array (RLS-hidden / deleted product) returns NO error, but a missing
      // label row would silently blank that product's EPA reg / gal-lb / REI / PHI —
      // abort (return null → caller toasts) so a compliance printout is never built
      // with missing label data (Codex P2; mirrors the WPS-notice path).
      if (pids.some((pid) => !labelById.has(pid))) return null;
      // KI-195: the EPA number the job kept; a failed read throws to the caller's catch (no PDF).
      if (!isNew && id && !sprayed?.batch) await applyKeptEpa(id, labelById, isEditable);
    }

    // Billed customers via the SECURITY DEFINER RPC (saved job_field_shares →
    // field_billing_defaults → primary customer_id), which resolves the CO-billed
    // customers an applicator's customers_select RLS hides (the #11 split-bill
    // omission). Only a SAVED job has rows to resolve; a brand-new/unsaved job (no id)
    // uses the in-memory fallback below.
    const batchPayers = id ? await readBatchReportPayers(id, sprayed, { office: !isCrew, required: strict }) : null;
    let billedCustomers: ApplicatorSheetData['customers'] = batchPayers?.customers ?? [];
    let resolveComplete = batchPayers !== null;
    if (!batchPayers && !isNew && id) {
      const resolved = await resolveBilledCustomers(id);
      billedCustomers = isCrew ? requireApplicatorSheetPayers(resolved.customers, resolved.complete) : resolved.customers;
      resolveComplete = resolved.complete;
    }

    if (strict) {
      // COMPLIANCE (#11): refuse a silently-partial customer set — abort, no PDF/stamp.
      if (!resolveComplete) return null;
    } else {
      // #9 FIELD SHEET: restore the shipped fallback semantics. If the RPC produced no
      // usable customers (unsaved job, or resolution gap), seed from the in-memory
      // share/primary state — a null-named billed customer prints as "Customer", and an
      // empty set falls back to the primary customer (so the sheet always has a line).
      if (billedCustomers.length === 0) {
        const billedIds = [...new Set((shareRows.length > 0 ? shareRows.map((s) => s.customer_id) : [customerId]).filter(Boolean))];
        const custMap = new Map<string, { customer_name: string; account_number: string | null }>();
        billedIds.forEach((cid) => {
          const c = customers.find((cc) => cc.id === cid);
          // A billed customer with a null/blank farm_name still prints as "Customer"
          // (shipped #9 behavior) rather than being silently dropped.
          const name = c?.farm_name || 'Customer';
          custMap.set(`${name}|${c?.account_number ?? ''}`, { customer_name: name, account_number: c?.account_number ?? null });
        });
        // Empty custMap → fall back to the primary customer (never print no customer).
        if (custMap.size === 0 && customerId) {
          const c = customers.find((cc) => cc.id === customerId);
          const name = c?.farm_name || 'Customer';
          custMap.set(`${name}|${c?.account_number ?? ''}`, { customer_name: name, account_number: c?.account_number ?? null });
        }
        billedCustomers = [...custMap.values()];
      }
    }

    // Applicator name: the `applicators` picker list is active-only, so a job whose
    // saved applicator has since been DEACTIVATED would print a blank name. Resolve
    // it directly from profile_public_view by id when it's not in the active list
    // (never a profiles embed — RLS) so the compliance printout keeps the name (Codex P2).
    let applicatorName = applicators.find((a) => a.id === applicatorId)?.full_name || null;
    if (applicatorId && !applicatorName) {
      const { data: prof } = await supabase
        .from('profile_public_view')
        .select('full_name')
        .eq('id', applicatorId)
        .maybeSingle();
      applicatorName = (prof as { full_name?: string | null } | null)?.full_name ?? null;
    }

    return buildApplicatorSheetData({
      job_number: jobNumber || 'draft',
      customers: billedCustomers,
      billingSplits: batchPayers?.splits,
      scheduled_date: jobDate,
      scheduled_time: scheduledTime || null,
      applicator_name: applicatorName,
      vehicle_name: vehicles.find((v) => v.id === vehicleId)?.vehicle_name || null,
      loader_comment: loaderComment || null,
      filedPasses: sprayed?.batch?.passes,
      filedAcres: sprayed?.sprayedAcres,
      filedApplication,
      fields: sprayedFields(sprayed, fieldRows
        .filter((f) => f.field_id)
        .map((f) => {
          const fld = allFields.find((af) => af.id === f.field_id);
          return {
            field_id: f.field_id,
            field_name: fld?.field_name || 'Field',
            county: fld?.county || null,
            state: fld?.state || null,
            acres: parseFloat(f.acres_to_treat) || 0,
            crop: reportCrop(f.crop, fld?.crop_type, sprayed, finished),
            pest: f.pests || null,
            sort_order: f.sort_order,
          };
        })),
      products: sprayedProducts(sprayed, chemRows
        .filter((c) => c.product_id)
        .map((c) => {
          const lbl = labelById.get(c.product_id);
          return {
            product_name: c.product_name || 'Product',
            product_id: c.product_id,
            rate_per_acre: parseFloat(c.rate_per_acre) || null,
            rate_unit: c.rate_unit || null,
            // The Total Applied quantity's measure unit (e.g. GAL/LB) — drives the
            // gal/lb conversion + labels Total Applied, matching the in-page
            // preview + loader worksheet. NOT rate_unit (per-acre).
            unit: c.unit || null,
            // Preserve a real 0 (only a BLANK quantity → null), matching the raw-quantity
            // convention the fetch path uses — so JobDetail's #11 report and the Jobs-list
            // report print byte-identical totals for a zero-quantity line (was
            // `parseFloat(c.quantity) || null`, which coerced a real 0 → null).
            total_quantity: c.quantity.trim() === '' ? null : parseFloat(c.quantity),
            product_form: lbl?.product_form ?? null,
            rei_hours: c.rei_hours !== '' ? parseFloat(c.rei_hours) : (lbl?.rei_hours ?? null),
            phi_days: c.phi_days !== '' ? parseFloat(c.phi_days) : (lbl?.phi_days ?? null),
            epa_registration: lbl?.epa_registration ?? null,
          };
        })),
    });
  };

  // Generate the Applicator Field Sheet packet in the chosen format. Built from
  // the SAVED job (blocked while dirty, like the WPS notice) so the printed
  // figures match the persisted record. Fields print IN ROUTE ORDER (sort_order).
  const handleGenerateSheet = async ({ format, options }: ApplicatorPrintSelection) => {
    if (!canGenerateWpsNotice({ isDirty })) {
      toast('error', 'Save the job before printing the field sheet — it must match the saved record.');
      return;
    }
    setGeneratingSheet(format);
    try {
      // The crew path requires all payer identities even in field-sheet mode.
      const sheetData = await buildSheetDataFromState(false);
      if (!sheetData || (!sheetData.filedPasses && (sheetData.products.length === 0 || sheetData.fields.length === 0))) {
        toast('error', 'Could not load product data — try again before printing the field sheet.');
        setGeneratingSheet(null);
        return;
      }

      // Resolve the Custom layout config (only needed for the Custom format).
      // A failed/absent settings read falls back to the inert default (no error).
      let customCfg = null;
      if (format === 'custom') {
        const { data: cfgRow } = await supabase
          .from('app_settings')
          .select('setting_value')
          .eq('setting_key', 'applicator_sheet_custom')
          .maybeSingle();
        customCfg = parseCustomConfig((cfgRow as { setting_value?: string } | null)?.setting_value ?? null);
      }

      const printableData = !isNew && id
        ? await prepareApplicatorSheetPrintData(id, sheetData, options, isEditable)
        : sheetData;
      await generateApplicatorSheetPdf(printableData, format, customCfg, {
        includeBillingSplits: isEditable && options.includeBillingSplits,
        blankSections: options.blankSections,
        includePreviousApplications: options.includePreviousApplications,
        showBanner: options.showBanner,
      });

      // Stamp printed status + who (ChemMan "Printed" column). Best-effort.
      if (!isNew && id) {
        try { await stampJobPrinted(id); } catch { /* non-blocking */ }
      }
      if (profile) logActivity({ event: 'applicator_sheet_printed', description: `${SHEET_FORMAT_LABELS[format]} generated for job ${jobNumber}`, performedBy: profile.id, entityType: 'job', entityId: id });
      setPrintOptionsOpen(false);
    } catch (err) {
      const failure = describeApplicatorPrintFailure(err, 'Failed to generate field sheet');
      if (failure.report) {
        Sentry.captureException(toSentryError(err), { extra: { context: 'applicator_sheet_pdf' } });
      }
      toast('error', failure.message);
    }
    setGeneratingSheet(null);
  };

  // Map pages only: an extra maps print for the crew. No job order, so no "printed" stamp.
  const handleMapPagesOnly = async () => {
    if (isNew || !id || !canGenerateWpsNotice({ isDirty })) {
      toast('error', 'Save the job before printing its maps — they must match the saved record.');
      return;
    }
    setGeneratingSheet('original');
    try {
      const sheetData = await buildSheetDataFromState(false, false);
      if (sheetData) await printApplicatorMapPages(id, sheetData);
      else toast('error', 'Could not load the job — try again before printing its maps.');
    } catch (err) {
      if (err instanceof Error && err.message === NO_MAP_PAGES_MESSAGE) {
        toast('error', err.message);
      } else {
        const failure = describeApplicatorPrintFailure(err, 'Failed to print the field maps');
        if (failure.report) {
          Sentry.captureException(toSentryError(err), { extra: { context: 'applicator_map_pages_pdf' } });
        }
        toast('error', failure.message);
      }
    }
    setGeneratingSheet(null);
  };

  // #11: generate the Chemical Application Report — the official per-job record of
  // exactly what chemical went on each field (handed to a customer or regulator).
  // Built from the SAVED job (blocked while dirty) via the SAME shared gatherer as
  // the applicator field sheet, so every product, rate, total and gal/lb conversion
  // is byte-identical between the two documents.
  const handleChemicalReport = async () => {
    if (!canGenerateWpsNotice({ isDirty })) {
      toast('error', 'Save the job before printing the chemical report — it must match the saved record.');
      return;
    }
    setGeneratingChemReport(true);
    try {
      // #11 COMPLIANCE: strict (default) — a null result means product-label data or a
      // billed customer could not be fully resolved; refuse to print a partial record
      // and do NOT stamp printed_at.
      const sheetData = await buildSheetDataFromState(true);
      if (!sheetData || (!sheetData.filedPasses && (sheetData.products.length === 0 || sheetData.fields.length === 0))) {
        toast('error', 'Could not complete the chemical report — some product or billed-customer data could not be resolved. Try again.');
        setGeneratingChemReport(false);
        return;
      }
      const reportData = await reportFarm.choose(sheetData);
      if (!reportData) {
        setGeneratingChemReport(false);
        return;
      }
      await generateChemicalApplicationReportPdf(reportData);
      // Stamp printed status + who (ChemMan "Printed" column). Best-effort.
      if (!isNew && id) {
        try { await stampJobPrinted(id); } catch { /* non-blocking */ }
      }
      if (profile) logActivity({ event: 'chemical_application_report_printed', description: `Chemical Application Report generated for job ${jobNumber}${farmOfReport(reportData)}`, performedBy: profile.id, entityType: 'job', entityId: id });
    } catch (err) {
      const failure = describeApplicatorPrintFailure(err, 'Failed to generate chemical report');
      if (failure.report) Sentry.captureException(toSentryError(err), { extra: { context: 'chemical_application_report_pdf' } });
      toast('error', failure.message);
    }
    setGeneratingChemReport(false);
  };

  // #10: generate the Loader Worksheet PDF for this field job. Built from the SAVED
  // job (blocked while dirty, like the field sheet / WPS notice) so the printed
  // loads + per-load amounts match the persisted record. The per-load split is
  // computed inside generateLoaderWorksheetPdf from the SAME pure function the
  // in-page preview uses, so screen and paper agree.
  const handleLoaderWorksheet = async () => {
    if (!canGenerateWpsNotice({ isDirty })) {
      toast('error', 'Save the job before printing the loader worksheet — it must match the saved record.');
      return;
    }
    setPrintingLoader(true);
    try {
      // Saved jobs always go through the shared fetcher. It resolves a selected
      // saved worksheet first (or the untouched legacy fields when none is
      // selected), so the detail print and Jobs-list bulk print cannot diverge.
      if (!isNew && id) {
        const [savedWorksheetData] = await fetchLoaderWorksheetData([id], isEditable);
        if (!savedWorksheetData) {
          toast('error', 'Could not load the saved loader worksheet for printing.');
          setPrintingLoader(false);
          return;
        }
        await generateLoaderWorksheetPdf({ ...savedWorksheetData, display_mode: loaderDisplayMode });
      } else {
        // A brand-new, unsaved job still prints exactly from its form state.
        let loaderCustomers: ApplicatorSheetData['customers'] = [];
        const billedIds = [...new Set((shareRows.length > 0 ? shareRows.map((s) => s.customer_id) : [customerId]).filter(Boolean))];
        const custMap = new Map<string, { customer_name: string; account_number: string | null }>();
        billedIds.forEach((cid) => {
          const c = customers.find((cc) => cc.id === cid);
          const name = c?.farm_name || 'Customer';
          custMap.set(`${name}|${c?.account_number ?? ''}`, { customer_name: name, account_number: c?.account_number ?? null });
        });
        if (custMap.size === 0 && customerId) {
          const c = customers.find((cc) => cc.id === customerId);
          const name = c?.farm_name || 'Customer';
          custMap.set(`${name}|${c?.account_number ?? ''}`, { customer_name: name, account_number: c?.account_number ?? null });
        }
        loaderCustomers = [...custMap.values()];
        const loaderPrint = await newJobLoaderPrint(chemRows);
        await generateLoaderWorksheetPdf({
          job_number: jobNumber || 'draft',
          customers: loaderCustomers,
          scheduled_date: jobDate,
          scheduled_time: scheduledTime || null,
          applicator_name: applicators.find((a) => a.id === applicatorId)?.full_name || null,
          vehicle_name: selectedVehicle?.vehicle_name || savedVehicleName || null,
          total_acres: totalAcres,
          // Pass the raw carrier rate so the PDF matches the in-page preview.
          carrier_rate_gpa: !Number.isNaN(parsedCarrierRate) && parsedCarrierRate > 0 ? parsedCarrierRate : null,
          tank_capacity: effectiveCapacity,
          capacity_unit: (tankCapacity.trim() !== '' && effectiveCapacity === overrideCapacity) ? 'gal' : (assignedVehicleCapacityUnit || 'gal'),
          products: loaderPrint.products,
          weights: loaderPrint.weights,
          loader_comment: loaderComment || null,
        });
      }

      // Stamp printed status + who (ChemMan "Printed" column). Best-effort.
      if (!isNew && id) {
        try { await stampJobPrinted(id); } catch { /* non-blocking */ }
      }
      if (profile) logActivity({ event: 'loader_worksheet_printed', description: `Loader worksheet generated for job ${jobNumber}`, performedBy: profile.id, entityType: 'job', entityId: id });
    } catch (err) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'loader_worksheet_pdf' } });
      toast('error', 'Failed to generate loader worksheet');
    }
    setPrintingLoader(false);
  };

  const [vehicleId, setVehicleId] = useState('');
  const [recipeId, setRecipeId] = useState('');
  // U3 (#52): optional per-acre machine fee (e.g. Hagie Y-Drop). NULL = no service fee.
  const [applicationServiceId, setApplicationServiceId] = useState<string | null>(null);
  const [savedApplicationServiceName, setSavedApplicationServiceName] = useState<string | null>(null);
  const [savedApplicationServiceBillingSnapshot, setSavedApplicationServiceBillingSnapshot] =
    useState<JobApplicationServiceBillingSnapshot | null>(null);
  const [applicationServiceBillingPreview, setApplicationServiceBillingPreview] =
    useState<ApplicationServiceBillingPreview | null>(null);
  // U3 follow-up (Codex P2): true only while the current applicationServiceId came
  // from a customer's default, not the user's hand. An auto-filled value must be
  // RE-evaluated when the customer changes (a manual pick is never clobbered).
  const svcAutoFilledRef = useRef(false);
  const [notes, setNotes] = useState('');
  const [batchId, setBatchId] = useState('');
  const [quoteLinkage, setQuoteLinkage] = useState<{ quote_id: string; quote_number: string; section_name: string } | null>(null);

  const savedServiceId = savedApplicationServiceBillingSnapshot?.jobId === id ? savedApplicationServiceBillingSnapshot?.serviceId ?? null : null;
  // Asked only while it matters: the database will take the rig from this service, and the form has none.
  const serviceRig = useChoiceRead(VEHICLE_CARRIER_DEFAULT_DB_READY && !isCrew && !vehicleId
    && serviceIsNewToJob(isNew, savedServiceId, applicationServiceId) ? applicationServiceId : null, loadApplicationServiceRig);
  const vehicleRead = useChoiceRead(VEHICLE_CARRIER_DEFAULT_DB_READY && !isCrew && vehicleId ? vehicleId : null, loadVehicleCarrierDefault);

  // Offers a chosen vehicle's normal rate. A rate typed or cleared since the choice is the user's answer.
  // This and the fill below wait out a running save: its values are already taken, so the form must not move on.
  useEffect(() => {
    if (saving || !vehicleRead.read?.available || rateOffer?.vehicleId !== vehicleId) return;
    setRateOffer(null);
    if (vehicleRead.read.retired && serviceFilledRigRef.current === vehicleId) {
      // Retired since the service look-up: not filled in, as in the database.
      serviceFilledRigRef.current = null;
      setVehicleId('');
      return;
    }
    if (rateOffer.rateEdits !== carrierRateEditCountRef.current) return;
    const result = applyRigCarrierDefault(carrierRateValueRef.current, carrierRateAutoFilledRef.current, vehicleRead.read.defaultGpa);
    setCarrierRateGpa(result.value);
    carrierRateAutoFilledRef.current = result.autoFilled;
    setCarrierRateOrigin(result.origin);
  }, [saving, rateOffer, vehicleRead.read, vehicleId, carrierRateValueRef]);

  // Picking a service fills an empty rig with the service's active rig, as the database does on save,
  // so that rig's normal rate is offered before the save. The fresh look-up decides, not the vehicle list read earlier.
  useEffect(() => {
    if (saving || !serviceRigFill || lookupsLoading || serviceRig.status === 'loading' || serviceRig.status === 'failed') return;
    setServiceRigFill(null);
    const rig = serviceRig.read?.available ? serviceRig.read.rig : null;
    if (!rig) return;
    setVehicles((list) => (list.some((v) => v.id === rig.id) ? list.map((v) => (v.id === rig.id ? rig : v)) : [...list, rig]));
    serviceFilledRigRef.current = rig.id;
    setRateOffer({ vehicleId: rig.id, rateEdits: serviceRigFill.rateEdits });
    setVehicleId(rig.id);
  }, [saving, serviceRigFill, serviceRig.status, serviceRig.read, lookupsLoading]);

  // On a job load and on every new choice: nothing still pending from before may fill this one.
  const forgetVehicleFills = () => {
    serviceFilledRigRef.current = null;
    setRateOffer(null);
    setServiceRigFill(null);
  };
  // A rig's default rate leaves with the rig.
  const dropAutoFilledRate = () => {
    if (!carrierRateAutoFilledRef.current) return;
    carrierRateAutoFilledRef.current = false;
    setCarrierRateGpa('');
    setCarrierRateOrigin(null);
  };

  const changeService = (nextServiceId: string | null) => {
    // Two customers can share a default service: nothing changed, so a cleared vehicle stays cleared.
    if (nextServiceId === applicationServiceId) return;
    setApplicationServiceId(nextServiceId);
    if (vehicleId && vehicleId !== serviceFilledRigRef.current) return; // picked by hand
    // The last service's rig leaves at once, so a save at any moment lets the database fill the right one.
    forgetVehicleFills();
    dropAutoFilledRate();
    setVehicleId('');
    setServiceRigFill({ rateEdits: carrierRateEditCountRef.current });
  };

  const handleVehicleChange = (nextVehicleId: string) => {
    forgetVehicleFills();
    if (nextVehicleId) setRateOffer({ vehicleId: nextVehicleId, rateEdits: carrierRateEditCountRef.current });
    if (carrierRateOrigin === 'loaded') setCarrierRateOrigin('manual');
    dropAutoFilledRate();
    setVehicleId(nextVehicleId);
  };

  const handleCarrierRateEdit = (nextValue: string) => {
    carrierRateEditCountRef.current += 1;
    carrierRateAutoFilledRef.current = false;
    setCarrierRateOrigin(nextValue.trim() ? 'manual' : null);
    setCarrierRateGpa(nextValue);
  };

  useEffect(() => {
    if (!APPLICATION_SERVICE_BILLING_DB_READY || isCrew || !applicationServiceId) return;
    const jobKey = isNew ? 'new' : id;
    if (!jobKey) return;
    const savedSnapshotMatches = !isNew
      && savedApplicationServiceBillingSnapshot?.jobId === jobKey
      && savedApplicationServiceBillingSnapshot.serviceId === applicationServiceId;
    if (savedSnapshotMatches) return;

    let cancelled = false;
    const serviceId = applicationServiceId;
    setApplicationServiceBillingPreview({ jobKey, serviceId, billing: null, loadFailed: false });
    void (async () => {
      const read = await loadApplicationServiceBilling(serviceId);
      if (cancelled) return;
      if (!read.available || !read.billing) {
        setApplicationServiceBillingPreview({ jobKey, serviceId, billing: null, loadFailed: true });
        return;
      }
      setApplicationServiceBillingPreview({ jobKey, serviceId, billing: read.billing, loadFailed: false });
    })().catch((error: unknown) => {
      if (cancelled) return;
      setApplicationServiceBillingPreview({ jobKey, serviceId, billing: null, loadFailed: true });
      Sentry.captureException(toSentryError(error), {
        tags: { source: 'fetch', page: 'job-detail', context: 'application_service_billing_preview' },
      });
    });
    return () => { cancelled = true; };
  }, [applicationServiceId, id, isCrew, isNew, savedApplicationServiceBillingSnapshot]);

  const billingJobKey = isNew ? 'new' : id;
  const savedBillingMatchesSelection = !!applicationServiceId && !isNew
    && savedApplicationServiceBillingSnapshot?.jobId === billingJobKey
    && savedApplicationServiceBillingSnapshot?.serviceId === applicationServiceId;
  const previewMatchesSelection = !!applicationServiceId && !!billingJobKey
    && applicationServiceBillingPreview?.jobKey === billingJobKey
    && applicationServiceBillingPreview?.serviceId === applicationServiceId;
  const applicationServiceBilling = !applicationServiceId
    ? null
    : savedBillingMatchesSelection
      ? savedApplicationServiceBillingSnapshot?.billing ?? null
      : previewMatchesSelection
        ? applicationServiceBillingPreview?.billing ?? null
        : null;
  const applicationServiceBillingLoadFailed = !applicationServiceId
    ? false
    : savedBillingMatchesSelection
      ? savedApplicationServiceBillingSnapshot?.loadFailed ?? false
      : previewMatchesSelection
        ? applicationServiceBillingPreview?.loadFailed ?? false
        : false;

  // Sub-collections
  const [fieldRows, setFieldRows] = useState<FieldRow[]>([]);
  const [fieldPickerOpen, setFieldPickerOpen] = useState(false);
  /** Each map-picked field's owner, only shown: the page's own field list can be older than the map. */
  const [pickedOwners, setPickedOwners] = useState<Record<string, { id: string; name?: string }>>({});
  // Field-app parity #5: index of the field row currently being dragged to set
  // the applicator route order (null when no drag is in progress).
  const [dragFieldIndex, setDragFieldIndex] = useState<number | null>(null);
  const [chemRows, setChemRows] = useState<ChemRow[]>([]);
  const savedChemRowsRef = useRef<ChemRow[]>([]);
  const [activeSourceVendors, setActiveSourceVendors] = useState<JobSourceVendor[]>([]);
  const [savedSourceVendors, setSavedSourceVendors] = useState<JobSourceVendor[]>([]);
  const [savedSourceVendorIds, setSavedSourceVendorIds] = useState<string[]>([]);
  const [sourceVendorsAvailable, setSourceVendorsAvailable] = useState(false);
  const [sourceVendorsLoadFailed, setSourceVendorsLoadFailed] = useState(false);
  const [chemicalSourceRead, setChemicalSourceRead] = useState<{ jobKey: string; available: boolean }>({ jobKey: '', available: false });
  const [jobStockPathRead, setJobStockPathRead] = useState<{ jobKey: string; read: JobStockPathRead } | null>(null);
  // A crew member's read of the stock path (they cannot read the jobs row), for Start and Complete only.
  const [crewStockPathRead, setCrewStockPathRead] = useState<{ jobKey: string; read: JobStockPathRead } | null>(null);

  useEffect(() => {
    if (!FIELD_SOURCED_FROM_DB_READY || isCrew) {
      setActiveSourceVendors([]);
      setSourceVendorsAvailable(false);
      setSourceVendorsLoadFailed(false);
      return;
    }
    let cancelled = false;
    setSourceVendorsAvailable(false);
    setSourceVendorsLoadFailed(false);
    void loadActiveJobSourceVendors().then((read) => {
      if (cancelled) return;
      setActiveSourceVendors(read.vendors);
      setSourceVendorsAvailable(read.available);
      setSourceVendorsLoadFailed(!read.available);
    });
    return () => { cancelled = true; };
  }, [isCrew]);

  useEffect(() => {
    if (!FIELD_SOURCED_FROM_DB_READY || isCrew || !isNew) return;
    let cancelled = false;
    setSavedSourceVendors([]);
    setSavedSourceVendorIds([]);
    setChemicalSourceRead({ jobKey: 'new', available: false });
    void loadJobChemicalSources(null).then((read) => {
      if (!cancelled) setChemicalSourceRead({ jobKey: 'new', available: read.available });
    });
    return () => { cancelled = true; };
  }, [isNew, isCrew]);

  useEffect(() => {
    if (!FIELD_SOURCED_FROM_DB_READY || isCrew || isNew || !id) {
      if (!isNew) setJobStockPathRead(null);
      return;
    }
    let cancelled = false;
    const stillOnThisJob = captureRouteEpoch();
    setJobStockPathRead({ jobKey: id, read: { available: false, path: null, loading: true } });
    void loadJobStockPath(id).then((read) => {
      if (!cancelled && stillOnThisJob()) setJobStockPathRead({ jobKey: id, read });
    });
    return () => { cancelled = true; };
  }, [id, isNew, isCrew, captureRouteEpoch]);

  useEffect(() => {
    if (!isCrew || isNew || !id) {
      setCrewStockPathRead(null);
      return;
    }
    let cancelled = false;
    const stillOnThisJob = captureRouteEpoch();
    setCrewStockPathRead({ jobKey: id, read: { available: false, path: null, loading: true } });
    void loadCrewJobStockPath(id).then((read) => {
      if (!cancelled && stillOnThisJob()) setCrewStockPathRead({ jobKey: id, read });
    });
    return () => { cancelled = true; };
  }, [id, isNew, isCrew, captureRouteEpoch]);

  useEffect(() => {
    if (!FIELD_SOURCED_FROM_DB_READY || isCrew || !isNew) return;
    let cancelled = false;
    const stillOnThisJob = captureRouteEpoch();
    setJobStockPathRead({ jobKey: 'new', read: { available: false, path: null } });
    void loadNewJobStockPath().then((read) => {
      if (!cancelled && stillOnThisJob()) setJobStockPathRead({ jobKey: 'new', read });
    });
    return () => { cancelled = true; };
  }, [id, isNew, isCrew, captureRouteEpoch]);

  const jobStockPath: JobStockPathRead = useMemo(
    () => {
      const currentJobKey = isNew ? 'new' : (id ?? '');
      const currentRead = jobStockPathRead?.jobKey === currentJobKey
        ? jobStockPathRead.read
        : { available: false, path: null };
      return jobStockPathForSourcing(isNew ? null : id, currentRead, currentRead);
    },
    [id, isNew, jobStockPathRead],
  );
  const currentJobSourceKey = isNew ? 'new' : (id ?? '');
  const chemicalSourceDataAvailable = chemicalSourceRead.jobKey === currentJobSourceKey
    && chemicalSourceRead.available;
  const sourceVendorOptions = useMemo(() => {
    const activeById = new Map(activeSourceVendors.map((vendor) => [vendor.id, vendor]));
    const byId = new Map<string, JobSourceVendor>();
    savedSourceVendors.forEach((vendor) => {
      const activeVendor = activeById.get(vendor.id);
      // The saved-name RPC omits is_customer_source; only the active list can classify the vendor.
      byId.set(vendor.id, activeVendor ? { ...vendor, isCustomerSource: activeVendor.isCustomerSource } : vendor);
    });
    activeSourceVendors.forEach((vendor) => {
      if (!byId.has(vendor.id)) byId.set(vendor.id, vendor);
    });
    return [...byId.values()];
  }, [activeSourceVendors, savedSourceVendors]);
  const vendorSourcingOn = jobSupportsVendorSourcing(FIELD_SOURCED_FROM_DB_READY, !isCrew, jobStockPath);
  const legacySupplyLocked = legacyCustomerSuppliedLocked(FIELD_SOURCED_FROM_DB_READY, !isCrew, jobStockPath);
  // The rows as they bill: on a batch job the vendor, not the checkbox, decides customer supplied.
  // Until the line sources are read the saved ticks stand (the database set them from the vendor).
  const billedChemRows = useMemo(
    () => withVendorDecidedSupply(chemRows, vendorSourcingOn && chemicalSourceDataAvailable, sourceVendorOptions),
    [chemRows, vendorSourcingOn, chemicalSourceDataAvailable, sourceVendorOptions],
  );
  const [labelDismissal, setLabelDismissal] = useState<string | null>(null);
  // §5 (Label-Rate Guardrails): policy mode (warn default, never blocks) + earliest
  // planned harvest across the job's fields (for the PHI-vs-harvest warning) + the
  // block-mode admin-override modal state.
  const [guardrailMode, setGuardrailMode] = useState<GuardrailMode>(DEFAULT_GUARDRAIL_MODE);
  // §5 (Codex r6): the block-mode save gate FAILS CLOSED until BOTH the mode read AND the
  // by-id label fetch resolve, so an early Save can't slip an over-label line past block mode.
  const [guardrailModeLoaded, setGuardrailModeLoaded] = useState(false);
  // The product-id set whose by-id label fetch has settled; see jobLabelsLoaded below.
  const [jobLabelsLoadedKey, setJobLabelsLoadedKey] = useState<string | null>(null);
  const [harvestFound, setHarvestFound] = useState<{ lookup: string; date: string | null }>({ lookup: '', date: null });
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const overrideMixRef = useRef<ChemRow[] | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  // §5 (Codex follow-up): carries the confirmed over-label override reason ACROSS the
  // separate license-override confirmation round-trip, so an over-label job that ALSO needs
  // a license override still records its label-rate audit on the eventual save. Null when
  // there's no pending label override.
  //
  // Deliberately NOT paired with the job id it was raised for. Binding the reason to a job
  // and re-checking that at confirm time was written and then removed: the route effect
  // clears this ref and closes the prompt on every route commit, and the catch below refuses
  // to raise one for a job the operator has left, so a confirm can only ever be reached on
  // the job the prompt belongs to. A third check at the click would be unreachable — dead
  // code that reads like a guarantee and can never be shown to hold. (Codex CRX-SEC-002.)
  const pendingLicenseSaveRef = useRef<{ reason?: string; mix: ChemRow[] } | null>(null);
  // §5: label max per product for the lines ON THIS JOB — fetched by product_id WITHOUT an
  // is_active filter (Codex P2), so a now-INACTIVE product on a saved job still gets its
  // label max for the guardrail (allProducts is active-only). Authoritative over allProducts.
  //
  // Also carries product_form, for the same reason and a sharper one (Codex P2, 2026-08-23):
  // the form picks which conversion table fieldAppPricedQuantity uses, so a MISSING form
  // silently takes the liquid branch. On a discontinued DRY product that turns a correctly
  // carried line (1 oz/ac × 100 ac stored as 6.25 lb) into one that cannot be proven safe —
  // and chemLineBillingHazard fails closed, so the whole job becomes unsaveable. Resolving
  // the form by id, inactive included, is what keeps the guard from firing on good rows.
  const [jobProductLabels, setJobProductLabels] = useState<Map<string, { max_label_rate: number | null; max_label_rate_unit: string | null; product_form: ProductForm | null }>>(new Map());
  const [unitConversions, setUnitConversions] = useState<UnitConversion[]>([]);

  useEffect(() => {
    supabase.from('unit_conversions').select('*').order('unit').then(({ data, error }) => {
      if (error) return;
      setUnitConversions((data || []) as UnitConversion[]);
    });
  }, []);
  // Per-field customer shares, keyed by field. Empty until a field is added /
  // shares are loaded — then filled in from Field Setup, else the field's owner.
  const [shareRows, setShareRows] = useState<ShareRow[]>([]);
  // While a field's payer is unread its shares are empty, which a save would take as "no split": so a save waits for
  // every selected field (loading) and is refused when one could not be read (failed).
  const jobCanStillChange = isNew || jobSplitCanChange(status, deletedAt !== null);
  // Tank jobs bill the split of the day sprayed, so only an ordinary job is compared with Field Setup, until it is invoiced.
  const { splits: fieldSetupSplits, learn: learnFieldSetup } = useFieldSetupSplits(
    fieldRows.map((f) => f.field_id),
    isEditable && jobStockPath.path === 'at_completion' && deletedAt === null && (jobCanStillChange || status === 'completed'),
    baselineSettleTick,
  );
  const pickedFields = usePickedFields(
    isEditable && status === 'completed' && deletedAt === null && jobStockPath.path === 'at_completion' ? id : undefined, baselineSettleTick);
  /** The fields whose picked farm is changed on the page and not saved: an invoice would go to the one saved before. */
  const [unsavedPicks, setUnsavedPicks] = useState<readonly string[]>([]);
  const notePickUnsaved = useCallback((fieldId: string, unsaved: boolean) => setUnsavedPicks((known) => (
    known.includes(fieldId) === unsaved ? known : unsaved ? [...known, fieldId] : known.filter((listed) => listed !== fieldId))), []);
  // What is saved for a field whose payer could not be read, so Try again keeps that row as the first read would have.
  const unreadSavedRowsRef = useRef<ShareRow[]>([]);
  const fieldPayerReads = useFieldPayerReads((fieldId: string, payers: FieldPayers) => {
    learnFieldSetup(fieldId, payers);
    const filled = keepSavedRow(filledInShares(fieldId, payers, jobCanStillChange), unreadSavedRowsRef.current);
    baselineRef.current = baselineWithFilledIn(baselineRef.current, fieldId, filled);
    setShareRows((prev) => [...prev.filter((s) => s.field_id !== fieldId), ...filled]);
  }, status === 'in_progress' && !deletedAt ? id : undefined);
  const { read: readPayers, forget: forgetPayerRead, restart: restartPayerReads, stop: stopPayerReads } = fieldPayerReads;
  // "Use the field's split" reads the field again and applies that answer, as an unsaved edit of this field only. A failed
  // read changes nothing and blocks nothing; Save, Start and Complete wait for a running one.
  const splitToUseReads = useFieldPayerReads((fieldId: string, payers: FieldPayers) => {
    learnFieldSetup(fieldId, payers);
    setShareRows((prev) => (differsFromFieldSetup(prev.filter((s) => s.field_id === fieldId), payers.setupSplit)
      ? withFieldShares(prev, fieldId, filledInShares(fieldId, payers, true)) : prev));
  });
  const { read: readSplitToUse, forget: forgetSplitToUse, restart: restartSplitsToUse } = splitToUseReads;
  const splitToUseLoading = [...splitToUseReads.states.values()].includes('loading');

  // Applied info (completion)
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [completing, setCompleting] = useState(false);
  // #3269: the acres sprayed per field that this form confirms and sends.
  const completionAcres = useCompletionAcres(isNew ? undefined : id, isEditable);
  const completionInFlight = useRef(false);
  // A completion that got no answer: it may have been saved, so the next try sends exactly the same request and the form
  // is locked until the server answers.
  const [unansweredCompletion, setUnansweredCompletion] = useState<CompleteJobRequest | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // Entries kept from an earlier Cancel or unanswered try, shown when the dialog reopens (#3439).
  const [completeDraftKept, setCompleteDraftKept] = useState(false);
  const [appliedInfo, setAppliedInfo] = useState(NO_APPLIED_INFO);
  /** The completion form started the job, or may have, and the page has not read it again since. */
  const startedInForm = useRef(false);
  // Another job on this page: the last one's form, entries and unanswered try are not this job's.
  useLayoutEffect(() => {
    setShowCompleteModal(false);
    setUnansweredCompletion(null);
    setCompleteDraftKept(false);
    setAppliedInfo(NO_APPLIED_INFO);
    startedInForm.current = false;
  }, [id]);
  const completionField = completionAcres.review && (completionAcres.review.fields[0] ?? null);
  const completionFieldCentroid = useFieldCentroid(completionField?.fieldId ?? null);
  const completionWeather = useCompletionWeather(
    id, completionAcres.sprayedOn, completionAcres.review ? completionField?.fieldId ?? null : undefined, setAppliedInfo);
  const { fetching: fetchingWeather, forget: forgetFetchedWeather } = completionWeather;
  const entriesKept = completeDraftKept || completionAcres.draft === 'kept';

  const [quickTaskOpen, setQuickTaskOpen] = useState(false);

  // Transfer to invoice
  const [transferring, setTransferring] = useState(false);
  const [transferReconciliationPending, setTransferReconciliationPending] = useState(false);

  // Confirm modals
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false);
  useLayoutEffect(() => { setShowCompleteConfirm(false); }, [id]);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [showTransferConfirm, setShowTransferConfirm] = useState(false);

  // Recipe load modal
  const [showRecipeModal, setShowRecipeModal] = useState(false);
  // P2-4: crop-program templates loadable into the job chemicals (append-only).
  const [cropPrograms, setCropPrograms] = useState<CropProgram[]>([]);
  const [showProgramModal, setShowProgramModal] = useState(false);
  const [selectedProgramId, setSelectedProgramId] = useState('');
  const [loadingProgram, setLoadingProgram] = useState(false);
  const [selectedRecipeId, setSelectedRecipeId] = useState('');
  const [loadingRecipe, setLoadingRecipe] = useState(false);
  const chemLoadTicketRef = useRef(0);
  // Leaving the page cancels a load, so a late answer cannot change the last-used recipe.
  useEffect(() => () => { chemLoadTicketRef.current += 1; }, []);
  const chemLoadBasisRef = useLatestRef({ customerId, chemRows, fieldRows });
  /** Save as Recipe: the lines stored as a fixed total instead of a rate, by row index. */
  const [recipeTotalChoices, setRecipeTotalChoices] = useState<RecipeTotalChoices>({});
  // 'replace' wipes the current chem lines; 'append' merges the recipe in (so a
  // recipe can be loaded WITHOUT discarding hand-entered lines). Client-side, so
  // it never touches unrelated job data and works on a brand-new unsaved job.
  const [recipeMode, setRecipeMode] = useState<'replace' | 'append'>('replace');
  // "Use last used recipe" — per-browser shortcut (localStorage, no DB change).
  const [lastRecipeId, setLastRecipeIdState] = useState<string | null>(() => getLastRecipeId());
  // Save-current-chemicals-as-a-new-recipe modal
  const [showSaveRecipeModal, setShowSaveRecipeModal] = useState(false);
  const [newRecipeName, setNewRecipeName] = useState('');
  const [savingRecipe, setSavingRecipe] = useState(false);
  // Kept for a few minutes past this page too, so a retry after leaving and coming back finds the recipe a lost reply saved (#4665).
  const saveRecipeIdem = useIdempotencyKey('save_blend_recipe', profile?.id || '', '', true);
  const unconfirmedRecipes = useUnconfirmedRecipeSaves(profile?.id || ''); // recipe name to the save it may hold

  // A stable string of every editable form field — the unit of dirty comparison.
  const formSnapshot = useCallback(() => JSON.stringify({
    customerId, jobDate, scheduledTime, applicatorId, vehicleId, applicationServiceId, notes, batchId,
    callDate, dateProposed, timeProposed, scheduleDate, dateExpires, consultantId, groundCrewId,
    loaderComment, additionalInfo, internalMemo, carrierRateGpa, tankCapacity,
    fieldRows, chemRows, shareRows,
  }, withoutPayerNames), [customerId, jobDate, scheduledTime, applicatorId, vehicleId, applicationServiceId, notes, batchId,
       callDate, dateProposed, timeProposed, scheduleDate, dateExpires, consultantId, groundCrewId,
       loaderComment, additionalInfo, internalMemo, carrierRateGpa, tankCapacity,
       fieldRows, chemRows, shareRows]);

  // §5: load the earliest planned harvest date across the job's fields, SCOPED to the
  // seasons of the planned day and the days sprayed (field_crop_history holds one row per field/season, so without the
  // season filter an old prior-season harvest would falsely trip the PHI window). Re-runs
  // when the field set OR a season changes, and an answer counts only for the lookup it was read for.
  // No harvest row => no warning (graceful).
  const jobFieldKey = fieldRows.map((f) => f.field_id).filter(Boolean).sort().join(',');
  const harvestLookup = JSON.stringify([jobFieldKey, [...new Set([jobDate, sprayedDay || jobDate, lastPassLogged || jobDate].map((day) => computeSeason(day || undefined)))]]);
  const jobEarliestHarvestDate = harvestFound.lookup === harvestLookup ? harvestFound.date : null;
  useEffect(() => {
    let cancelled = false;
    const [fieldKey, seasons] = JSON.parse(harvestLookup) as [string, number[]];
    if (!fieldKey) return;
    (async () => {
      const { data, error } = await supabase
        .from('field_crop_history')
        .select('harvest_date')
        .in('field_id', fieldKey.split(','))
        .in('season', seasons)
        .not('harvest_date', 'is', null)
        .order('harvest_date', { ascending: true })
        .limit(1);
      if (cancelled) return;
      setHarvestFound({ lookup: harvestLookup, date: error ? null : (data as Array<{ harvest_date: string | null }> | null)?.[0]?.harvest_date ?? null });
    })();
    return () => { cancelled = true; };
  }, [harvestLookup]);

  // §5 (Codex P2): fetch the label max for THIS job's chemical products by id (no is_active
  // filter) so an inactive product still has its max for the rate-vs-max guardrail. Re-runs
  // when the set of product ids on the lines changes. A failed fetch => empty map (the row
  // falls back to the product's own details, see labelMaxFor).
  const chemProductIdKey = Array.from(new Set(chemRows.map((c) => c.product_id).filter(Boolean))).sort().join(',');
  // Loaded only for the CURRENT id set. A boolean flag stayed true from the empty set
  // for the render in which the job's lines arrived, before this effect could clear it,
  // so a Save in that window passed the fail-closed gate with no label data.
  const jobLabelsLoaded = jobLabelsLoadedKey === chemProductIdKey;
  useEffect(() => {
    let cancelled = false;
    const ids = chemProductIdKey ? chemProductIdKey.split(',') : [];
    if (ids.length === 0) { setJobProductLabels(new Map()); setJobLabelsLoadedKey(chemProductIdKey); return; }
    (async () => {
      const { data, error } = await supabase
        .from('products_crew')
        .select('id, max_label_rate, max_label_rate_unit, product_form')
        .in('id', ids);
      if (cancelled) return;
      if (error) { setJobProductLabels(new Map()); setJobLabelsLoadedKey(chemProductIdKey); return; }
      const m = new Map<string, { max_label_rate: number | null; max_label_rate_unit: string | null; product_form: ProductForm | null }>();
      for (const p of (data as unknown as Array<{ id: string; max_label_rate: number | null; max_label_rate_unit: string | null; product_form: string | null }> | null) ?? []) {
        m.set(p.id, {
          max_label_rate: p.max_label_rate,
          max_label_rate_unit: p.max_label_rate_unit,
          product_form: asProductForm(p.product_form),
        });
      }
      setJobProductLabels(m);
      setJobLabelsLoadedKey(chemProductIdKey);
    })();
    return () => { cancelled = true; };
  }, [chemProductIdKey]);

  // allProducts holds active products only, so a line's discontinued product is fetched by id and kept here.
  const [discontinuedProducts, setDiscontinuedProducts] = useState<ReadonlyMap<string, Product>>(new Map());
  const keepDiscontinuedProducts = useCallback((found: Product[]) =>
    setDiscontinuedProducts((prev) => new Map([...prev, ...found.map((p) => [p.id, p] as const)])), []);
  const productFor = useCallback((productId: string): Product | undefined =>
    allProducts.find((p) => p.id === productId) ?? discontinuedProducts.get(productId), [allProducts, discontinuedProducts]);

  // §5: resolve a line's label max: the by-id fetch wins, then the product itself. When that fetch failed, a
  // discontinued product still has its own details here, and nothing is saved until those are read (issue 4784).
  const labelMaxFor = useCallback((productId: string): { max_label_rate: number | null; max_label_rate_unit: string | null } => {
    const fromJob = jobProductLabels.get(productId);
    if (fromJob) return fromJob;
    const lp = productFor(productId);
    return { max_label_rate: lp?.max_label_rate ?? null, max_label_rate_unit: lp?.max_label_rate_unit ?? null };
  }, [jobProductLabels, productFor]);

  // Resolve a line's product form the same inactive-safe way: the by-id fetch wins, then
  // allProducts. Every caller that feeds a UNIT CONVERSION must come through here — reading
  // allProducts directly is what mis-classified discontinued products (Codex P2, 2026-08-23).
  const [missingProductAttempt, setMissingProductAttempt] = useState(0);
  const missingProductKey = lookupsLoading || isCrew ? '' : chemProductIdKey.split(',').filter((pid) => pid && !productFor(pid)).join(',');
  useEffect(() => {
    if (!missingProductKey) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.from('products').select(PRODUCT_COLUMNS).in('id', missingProductKey.split(','));
      if (error) throw error;
      const found = await withAdminCosts('products', (data || []) as unknown as Product[], isAdmin);
      if (!cancelled && found.length > 0) keepDiscontinuedProducts(found);
    })().catch((err) => Sentry.captureException(toSentryError(err), { tags: { source: 'fetch', action: 'load_job_discontinued_products' } }));
    return () => { cancelled = true; };
  }, [missingProductKey, missingProductAttempt, isAdmin, keepDiscontinuedProducts]);
  /** The unit and price checks need every line's product, so nothing is saved until each one is read. Asks again too. */
  const blockedByMissingProduct = (): boolean => {
    if (!missingProductKey) return false;
    const missing = chemRows.find((c) => missingProductKey.split(',').includes(c.product_id));
    toast('error', `The product details for "${missing?.product_name || 'a chemical line'}" are not loaded yet, so the line cannot be checked. Try again in a moment.`);
    setMissingProductAttempt((n) => n + 1);
    return true;
  };
  const productFormFor = useCallback((productId: string): ProductForm | null => {
    const fromJob = jobProductLabels.get(productId);
    if (fromJob) return fromJob.product_form;
    // The form read with the job covers a discontinued product whose own details are still loading.
    return asProductForm(productFor(productId)?.product_form ?? null)
      ?? chemRows.find((row) => row.product_id === productId)?.saved_product_form ?? null;
  }, [jobProductLabels, productFor, chemRows]);

  const chemLabelLines = useMemo(() => chemRows.map((c) => ({
    ...labelMaxFor(c.product_id),
    product_id: c.product_id || null,
    rate_per_acre: parseFloat(c.rate_per_acre) || null,
    rate_unit: c.rate_unit,
    product_form: productFormFor(c.product_id),
  })), [chemRows, labelMaxFor, productFormFor]);
  const chemRateComparisons = useMemo(() => compareMixToMaxRates(chemLabelLines), [chemLabelLines]);
  // §5: aggregate guardrail state from chemRows + allProducts (the live label max). Drives
  // the BLOCK-mode save gate — computed here in the page so it's correct regardless of the
  // active tab. 'cannot_compare' / 'no_label_max' never count toward the gate.
  const guardrailState = useMemo(() => {
    const overRateProducts: string[] = [];
    let phiHarvestWarnCount = 0;
    for (const [i, c] of chemRows.entries()) {
      if (!c.product_id) continue;
      if (chemRateComparisons[i].status === 'over') overRateProducts.push(c.product_name || allProducts.find((p) => p.id === c.product_id)?.product_name || 'Unnamed product');
      if (phiHarvestWarning(parseFloat(c.phi_days) || null, jobEarliestHarvestDate, harvestWaitFrom).status === 'inside_window') {
        phiHarvestWarnCount += 1;
      }
    }
    return { overRateCount: overRateProducts.length, overRateProducts, phiHarvestWarnCount };
  }, [chemRows, allProducts, chemRateComparisons, jobEarliestHarvestDate, harvestWaitFrom]);

  // BILLING-HAZARD GUARD. A row whose quantity is counted in the RATE's unit but priced per a
  // DIFFERENT `unit` invoices wrong by exactly their ratio, because transfer_job_to_invoice
  // multiplies quantity × price_per_unit_cents with NO conversion. The calculator converts the rate
  // into the line's unit, so this catches a saved or left-as-saved line whose two sides disagree.
  // Keyed by row index so the grid can mark the exact offending line.
  const chemBillingHazards = useMemo(() => {
    const byIndex = new Map<number, ChemBillingHazard>();
    const acres = sumAcresExact(fieldRows) ?? '0';
    chemRows.forEach((c, i) => {
      if (!c.product_id) return;
      const h = chemLineBillingHazard(c, acres, productFormFor(c.product_id), !isCrew);
      if (h.hazard) byIndex.set(i, h);
    });
    return byIndex;
  }, [isCrew, chemRows, fieldRows, productFormFor]);

  // Rows whose numbers are not fit to save at all, for reasons the billing-hazard guard
  // does not cover. Both fail closed rather than being silently coerced:
  //  • a rate unit with a NON-ACRE denominator ('oz/cwt'): baseUnitOfRate strips everything
  //    after the first '/', so the rate is treated as per-acre and quantity = rate × acres
  //    is simply the wrong amount. The live SQL normalize_rate_unit keeps such a string whole
  //    precisely so it can never match; the client did the opposite.
  //  • a blank / non-numeric / non-finite quantity or per-unit amount: buildJobChemicalsPayload
  //    coerces these with `parseFloat(...) || 0` and `parseInt(...) || 0`, so a typo silently
  //    saves a ZERO quantity or a ZERO price — a line that bills nothing and deducts nothing.
  const chemRowDefects = useMemo(() => {
    const byIndex = new Map<number, string>();
    // The acreage the server checks against: the sum over the fields being saved.
    const acres = sumAcres(fieldRows);
    const exactAcres = sumAcresExact(fieldRows);
    billedChemRows.forEach((c, i) => {
      if (!c.product_id) return;
      const moneyDefect = unreadableMoneyDefect(c);
      if (moneyDefect) {
        byIndex.set(i, moneyDefect);
        return;
      }
      // Only a customer-supplied line is $0; any other vendor's line bills normally (Mason, 2026-11-30).
      // On a batch job billedChemRows already derived it from the vendor (Mason, 2026-12-02).
      const customerSuppliedForBilling = c.customer_supplied;
      if (rateDenominatorIsUnrecognized(c.rate_unit)) {
        byIndex.set(i, `the rate unit "${c.rate_unit}" is measured per something other than acres, so a per-acre quantity cannot be derived from it`);
        return;
      }
      // save_job refuses a priced line whose units carry a character it cannot read; say so before Save.
      if ((isCrew || (parseInt(c.price_per_unit_cents) || 0) !== 0)
          && (unitHasCharacterSaveJobRefuses(c.rate_unit) || unitHasCharacterSaveJobRefuses(c.unit))) {
        byIndex.set(i, isCrew
          ? 'its Unit or rate unit contains an unrecognized character'
          : 'its Unit or rate unit contains a character this system cannot read, usually from a copy-and-paste; re-type both using plain letters');
        return;
      }
      // BLANK UNIT on a line that BILLS. chemLineBillingHazard can only flag a PROVEN
      // mismatch, so it stays silent when either unit is blank — which made clearing a
      // unit an off switch for the guard: the warning vanished while the same quantity ×
      // price still billed (Codex High, 2026-08-24). Mirrors the server's
      // CHEM_UNIT_UNSPECIFIED refusal (PR #446), including its exemptions: a
      // customer-supplied line (on a batch job: vendor Customer) and a line with neither a cost nor a price contribute
      // nothing to either total, and a zero quantity bills nothing — a line that cannot
      // bill cannot bill wrongly. parseFloat('') is NaN, which fails the ≠ 0 test toward
      // BLOCKING, so an unparseable quantity stays gated (the grammar rule below also
      // refuses it on its own).
      const blankSides = chemUnitUnspecifiedSides(c.rate_unit, c.unit);
      const lineProduct = productFor(c.product_id);
      const entryDefect = isCrew ? null : chemLineEntryDefect({ ...c, as_saved: c.saved_numbers === lineNumbers(c) }, exactAcres ?? '0', productFormFor(c.product_id), lineProduct?.rate_unit);
      // A recipe's rate loads with its unit blank: name the number and the usual unit instead.
      const rateNeedsUnit = entryDefect != null && c.driver === 'rate' && c.rate_unit.trim() === '';
      if (blankSides && !rateNeedsUnit
          && parseFloat(c.quantity) !== 0
          && (isCrew || (!customerSuppliedForBilling && jobChemicalCarriesMoney(c)))) {
        byIndex.set(i, blankUnitReason(blankSides, c, isCrew));
        return;
      }
      // Gate on the money helper's OWN grammar, not on Number.isFinite. They are not the
      // same test: Number('1e3') is a finite 1000, but centsTimesQuantity refuses exponent
      // notation and returns 0. Gating on the looser test let a save persist quantity 1000
      // on the line while writing 0 into jobs.total_cost_cents / total_price_cents — a
      // nonzero line behind a zero total. `<input type="number">` accepts '1e3', so this
      // is reachable by typing. One grammar, one gate. (Codex P2)
      if (entryDefect) {
        byIndex.set(i, entryDefect);
        return;
      }
      if (!isExactDecimalText(c.quantity)) {
        byIndex.set(i, isCrew
          ? 'its total applied is blank or is not a valid number'
          : 'its quantity is blank, or is not written as a plain number, and would not be billed correctly');
        return;
      }
      // The totals above multiply the exact decimal TEXT, but buildJobChemicalsPayload
      // persists the same field as parseFloat(quantity). A quantity carrying more precision
      // than a double can hold means those two are different numbers, so the stored total
      // and the stored line disagree by a cent. Refused, not rounded. (Codex P2, 2026-08-23)
      if (!quantitySurvivesSave(c.quantity)) {
        byIndex.set(i, isCrew
          ? 'its total applied has more decimal places than the system can store exactly'
          : 'its quantity has more decimal places than can be saved exactly, so the line total and the job total would not agree — round it to 4 decimal places or fewer');
        return;
      }
      // NEGATIVE amounts are refused outright (Codex High, 2026-08-25). The decimal and
      // safe-integer gates test grammar and precision, not SIGN, and the input's
      // HTML min="0" is advisory — a typed or pasted '-5' reaches the click handler
      // untouched. A negative quantity times a positive price bills a NEGATIVE line, and
      // negative cents invert it again; the server half (PR #446) refuses these shapes
      // (CHEM_QUANTITY_NOT_FINITE covers sign), so the mirror must too — a mirror more
      // lenient than the SQL is how a hard server failure ships with no on-screen warning.
      if (parseFloat(c.quantity) < 0) {
        byIndex.set(i, isCrew
          ? 'its total applied is negative'
          : 'its quantity is negative — a line cannot apply or bill a negative amount; use a credit memo or a return for corrections');
        return;
      }
      // F06 (2026-09-03): mirror of CHEM_QUANTITY_NOT_DERIVED on the units-equal path, with
      // the server's own tolerance. A line whose driver is unknown is left as saved when the
      // acreage changes (never guessed — see recomputeChemRowForAcres), so its rate and total
      // stop agreeing and save_job would refuse the WHOLE save with no warning. Naming the
      // row here turns that into a per-line instruction: re-typing either field re-derives
      // the other and records which one was typed. chemLineBillingHazard owns the different-
      // units path; its converted-unit Number arithmetic is tracked as a separate known issue.
      const expectedQty = exactAcres == null
        ? null
        : chemQuantityDisagreesWithRate(c, exactAcres);
      if (expectedQty != null) {
        byIndex.set(i, isCrew
          ? `its rate (${c.rate_per_acre} ${c.rate_unit}) over ${fmt4(acres)} acres gives ${fmt4(expectedQty)} ${c.unit}, but Total Applied is ${c.quantity} ${c.unit}`
          : `its rate (${c.rate_per_acre}/ac over ${fmt4(acres)} acres = ${fmt4(expectedQty)}) and its quantity (${c.quantity}) no longer agree — usually because the acres changed after the line was saved. Re-type the rate per acre to refill the quantity. Re-type the quantity only if ${c.quantity} is what will really be applied, because that changes the rate`);
        return;
      }
      if (isCrew) return;
      // Mirror of CHEM_QUANTITY_ZERO_BUT_EXPECTED: priced, a positive quantity was derivable,
      // and the line records 0. The invoice bills the quantity, so this would charge nothing.
      const expectedNonZero = customerSuppliedForBilling ? null : chemQuantityExpectedButZero(c, acres);
      if (expectedNonZero != null) {
        byIndex.set(i, `it records a quantity of 0 while carrying a price and a rate of ${c.rate_per_acre}/ac over ${fmt4(acres)} acres — the invoice would bill nothing for it. Enter the quantity applied, or clear the rate and the price if none was used`);
        return;
      }
      // Cents are WHOLE, so the gate has to be stricter for them than for a quantity.
      // isExactDecimalText('150.7') is true, but the saved total (parseInt, below) and
      // buildJobChemicalsPayload both TRUNCATE it to 150 — the operator's number would
      // change under them silently, visible only after a reload. Refuse it instead.
      const badCents = ([
        ['cost', c.cost_per_unit_cents],
        ['price', c.price_per_unit_cents],
      //
      // isSAFEInteger, not isInteger: Number('9007199254740993') silently rounds to
      // ...992 and still reports as an integer, so the looser check would admit a value
      // that has already lost precision before any arithmetic runs. Refusing above 2^53
      // keeps every cents amount that reaches the total exactly representable.
      ] as const).find(([side, raw]) => {
        // Ordinary Customer lines retain a cost for when they become billable again. A product with no
        // catalog cost has none to retain: it saves as $0, and costWhenBillableAgain asks for it then.
        if (raw === '' && customerSuppliedForBilling
            && (side === 'price' || (lineProduct != null && lineProduct.current_cost == null))) return false;
        return !isExactDecimalText(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 0;
      });
      if (badCents) {
        byIndex.set(i, `its ${badCents[0]} is blank, negative, or not an exact dollar amount, and would not be billed correctly`);
        return;
      }
      const unitDefect = customerSuppliedForBilling || parseFloat(c.quantity) === 0 ? null
        : stockUnitDefect(c.unit, lineProduct, productFormFor(c.product_id))
          ?? invoiceRoundingDefect(c, lineProduct?.inventory_unit, productFormFor(c.product_id));
      if (unitDefect) {
        byIndex.set(i, unitDefect);
        return;
      }
      const priceDefect = noTierPriceDefect(c, lineProduct, customerPricingTier, vendorSourcingOn);
      if (priceDefect) byIndex.set(i, priceDefect);
    });
    return byIndex;
  }, [isCrew, billedChemRows, fieldRows, productFor, productFormFor, customerPricingTier, vendorSourcingOn]);

  // SAFE-SCOPE U7: a job is "multi-owner" when its fields' billed shares span more
  // than one distinct customer — the same customer set transfer_job_to_invoice
  // bills from (job_fields <-> field_billing_defaults GROUP BY customer_id). On a
  // multi-owner job, Transfer to Invoice collapses every owner into ONE invoice
  // to the primary tenant; other owners' shares show as unpayable annotations.
  const distinctBilledCustomers = useMemo(
    () => new Set(shareRows.map((s) => s.customer_id).filter(Boolean)),
    [shareRows]
  );
  const isMultiOwner = distinctBilledCustomers.size > 1;
  // How this job takes stock, as this person's own read says (the office from the jobs row, crew from get_field_job_work).
  const startStockPath: JobStockPathRead = !isCrew ? jobStockPath
    : (crewStockPathRead && crewStockPathRead.jobKey === id ? crewStockPathRead.read : { available: false, path: null });
  // Before field sourcing every job took stock at completion.
  const startsAtCompletion = !FIELD_SOURCED_FROM_DB_READY || (startStockPath.available && startStockPath.path === 'at_completion');
  // A field-work job is billed another way, which can leave an owner's empty share off, so it has no such limit.
  const ownerAcres = useMemo(() => (startsAtCompletion ? billedOwnerAcres(fieldRows, shareRows) : []), [fieldRows, shareRows, startsAtCompletion]);

  // Single dirty engine: when no baseline is set yet, ADOPT the current form as the
  // clean baseline (but only once the load has settled, so we don't adopt a half-
  // populated form); thereafter compare. fetchJob / the new-job init reset the
  // baseline to null so a fresh load (or a post-save refetch) re-adopts cleanly.
  useEffect(() => {
    const snap = formSnapshot();
    if (baselineRef.current === null) {
      // Don't adopt while a refetch is still settling — a render fired between
      // fetchJob nulling the baseline and its state landing would otherwise
      // freeze the STALE form as "clean" (live bug 2026-07-11: isDirty stuck
      // true after every save until a page reload). The settle tick re-runs
      // this effect on the fully-refetched render.
      if (!loading && !baselineSettleGuardRef.current) {
        baselineRef.current = snap;
        setIsDirty(false);
      }
      return;
    }
    setIsDirty(snap !== baselineRef.current);
  }, [formSnapshot, loading, baselineSettleTick]);

  // Bumped on every lookup load: only the newest load may write its lists, so a
  // double-clicked Retry or a refresh racing the first load never lets an older
  // result (or an older failure) overwrite a newer one (Codex review, #1017).
  const lookupsLoadRef = useRef(0);
  const loadLookups = useCallback(async () => {
    const loadId = ++lookupsLoadRef.current;
    const superseded = () => loadId !== lookupsLoadRef.current;
    setLookupsLoading(true);
    setFieldsLookupReady(false);
    // Customers, fields and products are read page by page (Goal 4): these lists
    // name billed customers, size fields and price chemicals across the page, so
    // one request cut off at the server's row cap would silently drop records.
    const [custResult, fieldResult, prodResult, vehicleResult, appResult, recipeResult] = await Promise.all([
      isEditable
        ? fetchAllRows((from, to) => supabase.from('customers').select(JOB_CUSTOMER_COLUMNS, { count: 'exact' }).eq('is_active', true).order('farm_name').order('id').range(from, to))
        : fetchAllRows((from, to) => supabase.from('customers_crew').select(CREW_JOB_CUSTOMER_COLUMNS, { count: 'exact' }).eq('is_active', true).order('farm_name').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase.from('fields').select('*', { count: 'exact' }).order('field_name').order('id').range(from, to)),
      isEditable
        ? fetchAllRows((from, to) => supabase.from('products').select(`${PRODUCT_COLUMNS}, product_family:product_families(name)`, { count: 'exact' }).eq('is_active', true).order('product_name').order('id').range(from, to))
        : fetchAllRows((from, to) => supabase.from('products_crew').select(`${PRODUCT_CREW_COLUMNS}, product_family:product_families(name)`, { count: 'exact' }).eq('is_active', true).order('product_name').order('id').range(from, to)),
      supabase.from('vehicles').select(JOB_VEHICLE_COLUMNS).eq('status', 'active').order('vehicle_name'),
      // PR-07 follow-up: applicator picker only uses a.id + a.full_name + a.role; safe via view.
      supabase.from('profile_public_view').select('id, full_name, role, is_active').in('role', ['applicator', 'admin', 'sales_rep']).eq('is_active', true).order('full_name'),
      supabase.from('blend_recipes').select('*').eq('is_active', true).order('name'),
    ]);
    if (superseded()) return;
    const failures: string[] = [];
    if (custResult.error) {
      Sentry.captureException(custResult.error, { tags: { source: 'fetch', action: 'load_job_customers' } });
      toast('error', 'Failed to load Customers. Retry before editing this job.');
      failures.push('customers');
    }
    // A failed read clears the list: never keep a previous or partial one.
    setCustomers(custResult.error ? [] : (custResult.data || []) as JobCustomer[]);
    setCustomersLookupDone(true);
    if (!fieldResult.error) {
      setAllFields((fieldResult.data || []) as Field[]);
      setFieldsLookupReady(true);
    } else {
      Sentry.captureException(fieldResult.error, { tags: { source: 'fetch', action: 'load_job_fields' } });
      toast('error', 'Failed to load Fields. Retry before editing this job.');
      setAllFields([]);
      failures.push('fields');
    }
    if (prodResult.error) {
      Sentry.captureException(prodResult.error, { tags: { source: 'fetch', action: 'load_job_products' } });
      toast('error', 'Failed to load Products. Retry before editing job chemicals.');
      failures.push('products');
    }
    let productRows = prodResult.error ? [] : (prodResult.data || []) as unknown as PickerProduct[];
    try {
      productRows = await withAdminCosts('products', productRows, isAdmin);
    } catch (costErr) {
      if (superseded()) return;
      // An admin's autofill would otherwise fill a zero cost into the line it saves.
      Sentry.captureException(costErr, { tags: { source: 'fetch', action: 'load_job_product_costs' } });
      toast('error', 'Failed to load Products. Retry before editing job chemicals.');
      productRows = [];
      if (!failures.includes('products')) failures.push('products');
    }
    if (superseded()) return;
    if (vehicleResult.error) {
      Sentry.captureException(vehicleResult.error, { tags: { source: 'fetch', action: 'load_job_vehicles' } });
      toast('error', 'Failed to load Vehicles. Retry before editing this job.');
      failures.push('vehicles');
    }
    setAllProducts(productRows);
    setLookupLoadFailures(failures);
    setLookupsLoading(false);
    setVehicles(vehicleResult.error ? [] : (vehicleResult.data ?? []));
    setApplicators((appResult.data || []) as Profile[]);
    setRecipes((recipeResult.data || []) as BlendRecipe[]);

    // Field-app parity #6: active ground crews for the crew picker.
    const crewResult = await supabase
      .from('ground_crews').select('id, name').eq('is_active', true).order('name');
    if (superseded()) return;
    setGroundCrews((crewResult.data || []) as { id: string; name: string }[]);

    // §5: load the label-rate guardrail policy (warn default; failed/absent => warn).
    const grResult = await supabase
      .from('app_settings').select('setting_value').eq('setting_key', LABEL_RATE_GUARDRAIL_MODE_KEY).maybeSingle();
    if (superseded()) return;
    setGuardrailMode(parseGuardrailMode((grResult.data as { setting_value?: string } | null)?.setting_value ?? null));
    setGuardrailModeLoaded(true);

    // P2-4: load reusable crop-program templates (for "Load Program" into chemicals).
    const cpResult = await supabase
      .from('app_settings').select('setting_value').eq('setting_key', 'crop_programs').maybeSingle();
    if (superseded()) return;
    setCropPrograms(parseCropPrograms((cpResult.data as { setting_value?: string } | null)?.setting_value ?? null));

    // Staff-held license rows for the license-gate badge + pre-save check (B5)
    // Every license row, page by page: one request stopped at the server's row
    // cap, and a license past it would have read as missing (Goal 4 N11).
    const licResult = await fetchAllRows((from, to) => supabase
      .from('applicator_licenses')
      .select('id, profile_id, expiry_date, is_active', { count: 'exact' })
      .not('profile_id', 'is', null)
      .order('id')
      .range(from, to));
    if (superseded()) return;
    if (licResult.error) {
      Sentry.captureException(licResult.error, { tags: { source: 'fetch', action: 'job_license_gate' } });
      toast('error', 'Applicator licenses could not be loaded, so license checks may show a license as missing. Refresh to try again.');
    }
    const byProfile: Record<string, { expiry_date: string; is_active: boolean }[]> = {};
    ((licResult.data || []) as { profile_id: string; expiry_date: string; is_active: boolean }[]).forEach((l) => {
      (byProfile[l.profile_id] ||= []).push({ expiry_date: l.expiry_date, is_active: l.is_active });
    });
    setLicensesByProfile(byProfile);
  }, [toast, isAdmin, isEditable]);

  // #2188 (Sol r2): a job found deleted closes any dialog already open, so none can still act on it.
  // A layout effect, so the closing happens before the screen is painted and no click can land first (Luna MED).
  useLayoutEffect(() => {
    if (deletedAt === null && !changedElsewhere) return;
    setPrintOptionsOpen(false); setFieldPickerOpen(false); setShowLicenseOverrideConfirm(false);
    setShowCompleteConfirm(false); setShowCancelConfirm(false); setShowTransferConfirm(false);
    setAskedPreNotice(null); closePostNotice(); setDispatchWizardOpen(false);
    setShowRecipeModal(false); setShowSaveRecipeModal(false);
  }, [deletedAt, changedElsewhere, closePostNotice]);

  const [timesLoaded, setTimesLoaded] = useState(0);
  const fetchJob = useCallback(async () => {
    // Ticket for THIS run (see loadGenerationRef). A post-save / post-start refetch
    // issued while still on its own job shares the mounted run's ticket and proceeds
    // normally; one issued after the operator has moved on is caught by the id binding
    // below, since it carries the CURRENT ticket but the OLD job's id.
    const startedForId = id;
    // Reject an ALREADY-stale call before touching ANYTHING — before the ticket bump
    // below and before the two synchronous baseline writes. A handler that awaited an
    // RPC and is only now calling us would otherwise (a) null the baseline and raise
    // the settle guard for the job currently on screen, then bail after its own await
    // and never lower them again, and (b) burn a ticket, superseding the legitimate
    // load that IS in flight for this route. Either way the damage is done before the
    // first await, so ordering is the fix, not the check.
    //
    // (a) is Codex CRX-SEC-001: the dirty engine would never adopt a baseline for the
    // job on screen — isDirty frozen false, the unsaved-changes prompt dead, and the
    // "save before Start/Complete" gates bypassed, all while the page still LOOKS right.
    //
    // The ticket cannot serve as this test: it is claimed one line below, so at entry it
    // would always equal itself. Only the route is an independent witness this early.
    if (routeIdRef.current !== startedForId) return false;
    // Claim a UNIQUE ticket per CALL, not per route. Reading the ref without bumping it
    // let every post-save / post-start / post-cancel refetch on one route share a single
    // ticket, so none of them superseded any other and an older response could land on
    // top of a newer one. The handlers each carry their own in-flight flag, so the same
    // handler cannot double-fire — but two DIFFERENT handlers can overlap (Start Job in
    // flight, then Cancel Job), which is exactly that race. (Codex round 2, finding 2.)
    const generation = ++loadGenerationRef.current;
    // The ticket carries this predicate: it catches a superseded load of the SAME record,
    // where only call order separates the two runs in flight.
    //
    // The route clause is belt-and-braces and is NOT independently provable. An earlier
    // version of this comment claimed it reddened the stale-handler test; that claim was
    // wrong and has been retracted. Measured: removing this clause alone reddens nothing,
    // and it still reddens nothing with the entry check above ALSO removed. The reason is
    // structural — the layout effect writes loadGenerationRef and routeIdRef in the same
    // commit, so a route change can never move one without the other, and the entry check
    // rejects a stale-closure call before this predicate is ever consulted. Kept so the
    // predicate stays correct if those two writes are ever decoupled; do not cite it as
    // covered by a test.
    const isCurrentLoad = () => loadGenerationRef.current === generation
      && routeIdRef.current === startedForId;
    // Drop the baseline so the freshly-loaded form is re-adopted as clean once it
    // settles (also covers post-save refetches where loading stays false). The
    // settle guard defers adoption until this fetch's state has actually rendered.
    baselineSettleGuardRef.current = true;
    baselineRef.current = null;
    stopPayerReads();
    restartSplitsToUse([]);
    // The version is read before the job select, so a change landing in between can only refuse a Save, never be
    // overwritten. A failed read leaves no version, and Save then asks for a reload.
    const readVersion = async (): Promise<JobEditVersion | null> => {
      if (!isEditable) return null;
      try {
        return await readJobEditVersion(id!);
      } catch (versionErr) {
        Sentry.captureException(toSentryError(versionErr), { extra: { context: 'job_edit_version' } });
        return null;
      }
    };
    const before = await readVersion();
    let crewRows: Awaited<ReturnType<typeof fetchCrewJobDetailRows>> | undefined;
    let loaded: Awaited<ReturnType<typeof fetchJobDetailRecord>>;
    try {
      if (isEditable) loaded = await fetchJobDetailRecord(id!, true);
      else ({ record: loaded, rows: crewRows } = await readCrewJobDetail(id!));
    } catch (crewErr) {
      if (!isCurrentLoad()) return false;
      baselineSettleGuardRef.current = false;
      Sentry.captureException(toSentryError(crewErr), { tags: { source: 'fetch', page: 'job-detail' } });
      toast('error', 'Could not load job details');
      navigate('/jobs');
      return false;
    }
    const stableRead = await rereadJobDetailWhenVersionChanges({
      jobId: id!, isEditable, loaded, before, isCurrentLoad, readVersion,
    });
    loaded = stableRead.loaded;
    const { loadedVersion } = stableRead;
    const { data, error } = loaded;

    // Superseded — the operator is on a different job now. Install nothing. In
    // particular do NOT fall into the not-found branch below: its toast and its
    // redirect would fire against the job currently on screen. The newest run owns
    // the baseline refs, so this run leaves them untouched.
    if (!isCurrentLoad()) return false;

    if (error || !data) {
      baselineSettleGuardRef.current = false;
      toast('error', 'Job not found');
      navigate('/jobs');
      return false;
    }

    const j = data as unknown as JobDbRow;
    let crewPayerLabels: Map<string, string> | null | undefined;
    if (isCrew) {
      const { chemicals, shares, payerLabels } = crewRows ?? await fetchCrewJobDetailRows(id!);
      if (!isCurrentLoad()) return false;
      if (chemicals.error || shares.error) {
        baselineSettleGuardRef.current = false;
        Sentry.captureException(chemicals.error ?? shares.error, { tags: { source: 'fetch', page: 'job-detail' } });
        toast('error', 'Could not load job details');
        navigate('/jobs');
        return false;
      }
      j.job_chemicals = chemicals.data?.map((chemical) => ({ ...chemical, sort_order: chemical.sort_order ?? 0 }));
      j.job_field_shares = shares.data ?? [];
      crewPayerLabels = payerLabels;
    }

    // Cost is admin-only (Mason, 2026-10-15): only an admin's form carries the chemical cost.
    // A failed cost read installs nothing, so an admin can never save a zero cost by accident.
    try {
      j.job_chemicals = await withAdminCosts('job_chemicals', j.job_chemicals || [], isAdmin);
    } catch (costErr) {
      if (!isCurrentLoad()) return false;
      baselineSettleGuardRef.current = false;
      Sentry.captureException(costErr, { tags: { source: 'fetch', page: 'job-detail', context: 'job_chemical_costs' } });
      toast('error', 'Could not load this job\'s chemical costs. Retry before editing.');
      // Leave the skeleton for a retry panel; nothing was installed, so the job stays unsaveable.
      setCostLoadFailed(true);
      setLoading(false);
      return false;
    }
    setCostLoadFailed(false);
    if (!isCurrentLoad()) return false;

    // ---- Phase 1: finish every remaining round trip BEFORE installing anything. ----
    //
    // This function used to install the job onto the form here and THEN await two more
    // reads. That left a window in which the form already showed this job's customer,
    // date, notes and fields while a route change was still possible: navigating to
    // /jobs/new inside it correctly abandoned the rest of the load, but the new-job branch
    // only resets four pieces of state, so the customer, date, notes and field list stayed
    // on the blank form — and saving it INSERTED a brand-new job carrying another
    // customer's data, which then drove the field_billing_defaults split. A job billed to
    // a customer who never ordered it.
    //
    // Gathering first and installing last removes the window instead of widening the reset
    // list. A reset list has to be kept in step with ~30 setters by hand forever; this
    // ordering cannot drift, because the invariant is simply "no await below this point".
    // The last isCurrentLoad() check is therefore the real commit point. (Codex PR thread
    // at JobDetail.tsx:1813, original_commit_id 9cee23cc7.)
    //
    const detailReads = await fetchJobDetailSupplementalReads(id!, j, isEditable, isCrew);
    const {
      shares: savedShares,
      defaultsError,
      unreadPayerFieldIds,
      unreadSavedRows,
      sourceRead,
      sourceReadCoversRows,
      vendorDisplay,
      savedApplicationServiceBilling,
      applicationServiceBillingLoadFailed: billingColumnsLoadFailed,
      billingColumnsError,
    } = detailReads;
    if (!isCurrentLoad()) return false;
    if (defaultsError) Sentry.captureException(defaultsError, { tags: { source: 'fetch', page: 'job-detail', context: 'field_payers' } });
    if (billingColumnsError) Sentry.captureException(toSentryError(billingColumnsError), { tags: { source: 'fetch', page: 'job-detail', context: 'application_service_billing' } });
    if (crewPayerLabels === null || (isCrew && defaultsError)) toast('error', 'Could not load payer names');
    if (crewPayerLabels) {
      for (const share of savedShares) share.payerLabel = crewPayerLabels.get(share.customer_id);
    }

    // ---- Phase 2: install. NOTHING below this line may await. ----
    // Adding an await here re-opens the partial-install window described above; put any
    // new round trip in phase 1, above the last isCurrentLoad() check.
    setTimesLoaded((n) => n + 1);
    setJobNumber(j.job_number);
    setChemicalSourceRead({ jobKey: id!, available: detailReads.chemicalSourcesRead });
    setSavedSourceVendors(vendorDisplay.sourceVendors);
    setSavedSourceVendorIds(vendorDisplay.sourceVendorIds);
    setSavedApplicationServiceBillingSnapshot({
      jobId: id!,
      createdBy: j.created_by ?? null,
      serviceId: j.application_service_id || null,
      billing: savedApplicationServiceBilling,
      loadFailed: billingColumnsLoadFailed,
    });
    standsForRef.current = { id: id!, status: j.status, endedUnsprayed: j.field_ended_unsprayed_at != null };
    setStatus(j.status);
    setEndedUnsprayed(j.field_ended_unsprayed_at != null);
    setChangedElsewhere(false);
    setDeletedAt(j.deleted_at ?? null);
    setCustomerId(j.customer_id);
    setJobDate(j.job_date);
    setSavedJobDate(j.job_date);
    setScheduledTime(j.scheduled_time || '');
    setApplicatorId(j.applicator_id || '');
    setSavedApplicatorId(j.applicator_id || null);
    setVehicleId(j.vehicle_id || ''); forgetVehicleFills();
    // #10: keep the assigned vehicle's id + capacity from the embed (works even if
    // the vehicle is now inactive and absent from the active-only `vehicles` lookup).
    setSavedJobVehicleId(j.vehicle_id || null);
    setSavedVehicleCapacity(j.vehicle ? { name: j.vehicle.vehicle_name ?? null, gallons: j.vehicle.capacity_gallons ?? null, unit: j.vehicle.capacity_unit ?? null } : null);
    setRecipeId(j.recipe_id || '');
    setApplicationServiceId(j.application_service_id || null);
    setSavedApplicationServiceName(j.application_service?.name ?? null);
    setNotes(j.notes || '');
    setBatchId(j.batch_id || '');
    setCallDate(j.call_date || '');
    setDateProposed(j.date_proposed || '');
    setTimeProposed(j.time_proposed || '');
    setScheduleDate(j.schedule_date || '');
    setDateExpires(j.date_expires || '');
    setConsultantId(j.consultant_id || '');
    setGroundCrewId(j.ground_crew_id || '');
    setLoaderComment(j.loader_comment || '');
    setAdditionalInfo(j.additional_info || '');
    setInternalMemo(j.internal_memo || '');
    // #10 loader-worksheet inputs (numbers stored as strings in the form).
    setCarrierRateGpa(j.carrier_rate_gpa != null ? String(j.carrier_rate_gpa) : '');
    carrierRateAutoFilledRef.current = false;
    setCarrierRateOrigin(j.carrier_rate_gpa != null ? 'loaded' : null);
    setTankCapacity(j.loader_tank_capacity != null ? String(j.loader_tank_capacity) : '');
    loadedJobVersionRef.current = loadedVersion;
    savedLoaderRef.current = {
      groundCrewId: j.ground_crew_id || '',
      carrier: j.carrier_rate_gpa != null ? String(j.carrier_rate_gpa) : '',
      capacity: j.loader_tank_capacity != null ? String(j.loader_tank_capacity) : '',
    };
    setLoaderVesselId(ASSIGNED_VEHICLE_VESSEL_VALUE);
    // Quote traceability (typed via JobDbRow)
    if (j.quote_id) {
      setQuoteLinkage({ quote_id: j.quote_id, quote_number: j.quote?.quote_number || '', section_name: j.quote_section?.section_name || '' });
    }

    setFieldRows(
      // Field-app parity #5: sort_order is the deliberate applicator route order.
      // PostgREST does not guarantee embedded-row order, so sort explicitly here
      // (stable index tiebreak) — the field list, save (index -> sort_order), and
      // downstream printouts/map all read this single ordering.
      (j.job_fields || [])
        .map((f, idx) => ({ f, idx }))
        .sort((a, b) => (a.f.sort_order - b.f.sort_order) || (a.idx - b.idx))
        .map(({ f }) => ({
          field_id: f.field_id,
          field_name: f.field?.field_name || '',
          acres_to_treat: f.acres_to_treat?.toString() || '',
          planted_acres: f.planted_acres?.toString() || '',
          crop: f.crop || '',
          strip: f.strip || '',
          pests: f.pests || '',
          sort_order: f.sort_order,
        }))
    );
    setShareRows(savedShares);
    unreadSavedRowsRef.current = unreadSavedRows;
    restartPayerReads(unreadPayerFieldIds);
    restartSplitsToUse([]);

    // F06 (2026-09-03): the stored `driver` comes back with the row, so a reloaded line
    // follows the side the operator actually typed when the acreage changes. A line with
    // NO stored driver (saved before migration 20260903150000, or written by the
    // close-quote / recipe paths) reloads as undefined and recomputeChemRowForAcres leaves
    // it exactly as saved — guessing from quantity == rate x acres was tried and reverted
    // as unsound, because a hand-entered total satisfies that equality by construction
    // (Codex P1). For those lines the chemRowDefects mirror shows the disagreement on the
    // row instead of letting save_job roll the whole save back. Only the two values the
    // calculator produces are accepted here; anything else is treated as unknown.
    savedChemRowsRef.current = jobChemicalEditorRows(j.job_chemicals, sourceReadCoversRows ? sourceRead.sourcesByChemicalId : {});
    setChemRows(structuredClone(savedChemRowsRef.current));

    const aiData = Array.isArray(j.applied_info) ? j.applied_info[0] : j.applied_info;
    setSprayedDay(aiData?.actual_start_time ? todayInBusinessTz(new Date(aiData.actual_start_time)) : null);
    // A start saves the hour it began and no details: what the Complete form holds then stays.
    const onlyStarted = aiData && j.status === 'in_progress' && [aiData.wind_speed, aiData.wind_direction, aiData.temperature, aiData.humidity,
      aiData.actual_gallons_applied, aiData.notes].every((value) => value === null || value === undefined || value === '');
    if (aiData && !onlyStarted) {
      forgetFetchedWeather();
      setAppliedInfo({
        wind_speed: aiData.wind_speed?.toString() || '',
        wind_direction: aiData.wind_direction || '',
        temperature: aiData.temperature?.toString() || '',
        humidity: aiData.humidity?.toString() || '',
        actual_gallons_applied: aiData.actual_gallons_applied?.toString() || '',
        notes: aiData.notes || '',
      });
    }

    setLoading(false);
    // Everything this fetch sets is now queued in THIS batch — drop the guard and
    // tick so the dirty engine adopts the baseline on the settled render.
    baselineSettleGuardRef.current = false;
    setBaselineSettleTick((t) => t + 1);
    // initialLoadDone is armed by the loading-settle effect (rAF after loading=false).
    return true;
  }, [id, toast, navigate, isAdmin, isEditable, isCrew, forgetFetchedWeather, stopPayerReads, restartPayerReads, restartSplitsToUse]);

  // Route invalidation runs in a LAYOUT effect, not the passive one below. Passive
  // effects are deferred: React commits the new route's render and can yield to the
  // event loop before they run, and a job-A response settling in that gap would still
  // read the OLD routeIdRef, pass isCurrentLoad(), and install A's values on B's route
  // — the original data-corruption outcome. Layout effects run synchronously inside the
  // commit, so no promise continuation can interleave between the route changing and
  // this ref being updated. (Codex round 2, finding 1.)
  //
  // setLoading(true) is the other half, and it is not cosmetic. `loading` is seeded once
  // at mount (useState(!isNew)), so on a saved-job -> saved-job navigation it stayed
  // false for the whole load window: the form kept rendering the PREVIOUS job's values,
  // fully editable, with Save live — while `id`, which handleSave writes to, had already
  // become the new job's. An operator saving in that window wrote one job's data onto
  // another's row, which is the exact corruption this page-level guard exists to prevent.
  // Gating on `loading` swaps the form for the skeleton until the new job's data lands.
  //
  // WHAT THE ROUTE-ID REMOUNT CHANGED (see src/components/JobDetailRoute.tsx). The route now keys
  // this component by job id, so a job -> job navigation UNMOUNTS this instance and mounts a
  // fresh one. Within one mount `id` can therefore never change. That makes parts of the
  // machinery below redundant IN PRODUCTION, and saying so is the point — an unreachable guard
  // that reads like a guarantee is worse than no guard:
  //
  //   - Redundant while the route stays keyed: every `routeIdRef` comparison (it can no longer
  //     differ from `id`); the `setLoading(true)` below (a saved job now MOUNTS with loading
  //     true, from useState(!isNew)); and the license-prompt close below (a fresh instance
  //     starts with the prompt shut).
  //   - Still load-bearing: the epoch counter, because leaving this page — to another job or
  //     off JobDetail entirely — now always unmounts, and the cleanup below is what tells an
  //     in-flight handler its record is gone. It is the guard that survived the remount, not
  //     the one the remount replaced.
  //   - Still load-bearing: the load-generation ticket and fetchJob's gather/install split,
  //     which order two loads of the SAME job inside one mount. A remount cannot help there.
  //
  // All of it is KEPT deliberately. The tests below mount this component directly, WITHOUT the
  // route's key, so they continue to exercise the redundant paths — that is what keeps them
  // honest if the key is ever dropped, and JobDetailRoute.test.tsx pins the key itself so the
  // two cannot silently diverge. Do not delete a guard here on the grounds that the remount
  // covers it without first removing that pin and saying so out loud.
  useLayoutEffect(() => {
    loadGenerationRef.current += 1;
    routeEpochRef.current += 1;
    routeIdRef.current = id;
    standsForRef.current = null;
    if (!isNew && id) setLoading(true);
    // An open license-override prompt must not survive a route change. It is a modal whose
    // confirm SAVES a job, so leaving it standing over the next record invites an admin to
    // authorize an administrative override against a job nobody asked to override. Closing
    // it here removes the window for a prompt already on screen; the gate in performSave's
    // catch is what stops a LATE rejection raising one over the next job. (Codex
    // CRX-SEC-002.)
    pendingLicenseSaveRef.current = null;
    setShowLicenseOverrideConfirm(false);
    // Invalidate the route epoch on UNMOUNT as well as on the next route commit. Only the
    // body above bumped it, and the body does not run when the page is left entirely, so
    // after navigating AWAY from JobDetail a save or transfer still in flight saw
    // stillOnThisJob() === true: it could toast, clear the dirty flag, or navigate() the
    // operator off whatever page they had moved to, all from the closure of a page that is
    // gone. The passive effect below already does exactly this for its own ticket, which is
    // why the ticket was covered and the epoch was not. Re-running this effect fires the
    // cleanup too, so a job -> job navigation bumps twice; the counter is only ever compared
    // for equality, so an extra bump invalidates nothing that a single bump would not.
    // (Codex CRX-SEC-001.)
    return () => { routeEpochRef.current += 1; };
  }, [id, isNew]);

  useEffect(() => {
    // Await lookups FIRST so every lookup-driven re-render happens before the job
    // rows are populated and dirty-tracking is armed — otherwise a late-landing
    // lookup re-render after arming would mark a freshly-opened job dirty.
    // Take this run's ticket BEFORE any await, and before fetchJob captures it.
    // With the route keyed, a job -> job move REMOUNTS and this effect runs fresh; in the
    // tests' unkeyed direct mounts it re-runs instead. Either way, this effect running IS
    // the "operator moved to another job" signal; the cleanup below bumps for unmount too.
    // The layout effect above has already bumped and re-pointed routeIdRef for this
    // commit; bumping again here is monotonic and harmless.
    const generation = ++loadGenerationRef.current;
    const isCurrentLoad = () => loadGenerationRef.current === generation;
    // A superseded fetchJob bails without clearing the settle guard it raised, and
    // the new-job branch below never calls fetchJob at all — so on job -> /jobs/new
    // the guard would stick true, the dirty engine would never adopt a baseline,
    // and the unsaved-changes prompt would silently stop protecting that form.
    // The run starting HERE owns the guard: reset it before anyone awaits. Only
    // fetchJob raises it, synchronously at entry — and its entry check rejects any
    // call already bound to a different job, so nothing can raise it again on this
    // job's behalf after this point. Both halves are needed: this reset alone does
    // not help against a stale handler that calls fetchJob LATER, because the effect
    // does not re-run when it does (Codex CRX-SEC-001).
    baselineSettleGuardRef.current = false;
    (async () => {
      await loadLookups();
      // Lookups are record-independent, so landing them late is harmless — but
      // everything past this point is specific to ONE job, so a superseded run
      // must stop here. Without this, the cancelled /jobs/new run would go on to
      // clear the vessel and tank capacity of the job that is
      // now on screen.
      if (!isCurrentLoad()) return;
      if (!isNew && id) {
        await fetchJob();
      } else {
        // `loading` is seeded once, at mount (useState(!isNew)), so arriving here
        // from a saved job leaves it true — and the superseded fetchJob that would
        // have cleared it now bails. A new job is never loading; say so explicitly
        // or the page sits on its skeleton forever. No-op on a direct /jobs/new.
        setLoading(false);
        setLoaderVesselId(ASSIGNED_VEHICLE_VESSEL_VALUE);
        setTankCapacity('');
        // The previewed job number is the only thing standing between the operator
        // and a job they cannot save. `if (!error && data)` discarded BOTH failure
        // shapes — a raised error and an empty reply — leaving the field blank with
        // no explanation. Since the F2 number-generator gate applied live
        // (2026-09-04), a deactivated or out-of-role profile hits exactly that path.
        // Mirror the CycleCounts shape: throw the failure into one handler and say
        // what happened.
        //
        // next_job_number() RESERVES NOTHING — it reads MAX(job_number)+1 under a
        // transaction-scoped advisory lock and returns text; save_job() assigns the
        // number that is actually kept. So this is a preview, and the wording below
        // must not promise the operator that a number is being held for them.
        //
        // MERGE 2026-09-06: main gated these UI effects on a `cancelled` boolean set
        // in the effect cleanup. This branch already carries a stronger primitive for
        // the same hazard — isCurrentLoad(), a generation ticket — so the invariant is
        // expressed once, in that form, rather than carrying two mechanisms for one
        // rule. A boolean only knows "this effect run was torn down"; the ticket also
        // survives A -> B -> A navigation, where a remount re-arms a fresh
        // `cancelled = false` while the first visit's reply is still in flight.
        //
        // Sentry stays UNGATED, exactly as main had it: a real server failure happened
        // and is worth reporting even though the operator has moved on. That is the
        // same partition this file applies to the save receipt — gate what lands on
        // THIS page, never what merely records a fact.
        try {
          const { data, error } = await supabase.rpc('next_job_number');
          if (error) throw error;
          const previewedJobNumber = assertRpcResult<string>(data, 'next_job_number');
          if (isCurrentLoad()) setJobNumber(previewedJobNumber);
        } catch (err: unknown) {
          // Supabase errors are plain objects; keep their message (e.g. INSUFFICIENT_ROLE).
          Sentry.captureException(
            toSentryError(err),
            { tags: { source: 'rpc', action: 'next_job_number' } },
          );
          if (isCurrentLoad()) {
            toast(
              'error',
              hasRpcCode(err, RpcErrorCodes.INSUFFICIENT_ROLE)
                ? 'Your account is not permitted to start a new job. Ask an administrator to check your role before entering one.'
                : `Could not load the next job number — ${sanitizeError(err)}. Reload before entering this job.`,
            );
          }
        }
        const recipeParam = searchParams.get('recipe_id');
        if (recipeParam && isCurrentLoad()) setRecipeId(recipeParam);
        // New job: loading is already false; the loading-settle effect arms
        // initialLoadDone after the first committed frame.
      }
    })();
    // Supersede this run on unmount as well as on re-run. The next run takes a
    // fresh ticket with ++, so the counter stays monotonic either way.
    return () => { loadGenerationRef.current += 1; };
  }, [id, fetchJob, isNew, loadLookups, searchParams, toast]);

  // U12 Codex R3 #2: does the current APPLICATOR hold an active ('dispatched')
  // job_location_dispatches row on this job? The assignment-unification migration
  // authorizes such a dispatchee to start/complete server-side, so the UI gate
  // must match. The probe deliberately has NO applicator_id filter (A3), so a
  // CREW-member dispatch also lights the gate: RLS scopes the read to the caller's
  // own rows + their active crew's rows, and start_job (via _is_dispatched_to_me's
  // crew branch) and complete_job (direct ground_crew_members check) authorize
  // crew members server-side. Best-effort: any error leaves the gate false (office
  // roles never depend on it, and the RPC stays authoritative for the stricter
  // rules either way).
  useEffect(() => {
    setHasActiveDispatch(false);
    if (isNew || !id || !profile?.id || role !== 'applicator') {
      return;
    }
    let cancelled = false;
    (async () => {
      const res = await supabase
        .from('job_location_dispatches')
        .select('id')
        .eq('job_id', id)
        .eq('dispatch_status', 'dispatched')
        .limit(1);
      if (!cancelled) setHasActiveDispatch(!res.error && (res.data?.length ?? 0) > 0);
    })();
    return () => { cancelled = true; };
  }, [id, isNew, profile, role]);

  // Field-app parity #16: a ?tab= deep link (e.g. the Jobs-list "Map / Logs" action) scrolls
  // to that section once the page has rendered, and again when the param changes while
  // already on this job. An absent/invalid param leaves the scroll position alone.
  const deepLinkTab = searchParams.get('tab');
  useEffect(() => {
    if (loading || !deepLinkTab || !Object.prototype.hasOwnProperty.call(TAB_SECTION_ID, deepLinkTab)) return;
    const section = document.getElementById(TAB_SECTION_ID[deepLinkTab as TabKey]);
    if (typeof section?.scrollIntoView === 'function') section.scrollIntoView({ block: 'start' });
  }, [loading, deepLinkTab]);

  // Computed
  const customerFields = allFields.filter(f => !customerId || f.customer_id === customerId);
  const jobPickerBillableAcresById = useMemo(
    () => new Map(allFields.map((field) => [field.id, billableAcres(field.override_acres, field.measured_acres, field.total_acres)])),
    [allFields],
  );
  const totalAcres = sumAcres(fieldRows);
  // #53/#54: a customer-supplied product (on a batch job: vendor "Customer", Mason 2026-12-02)
  // contributes 0 to both job totals (mirrors the server's $0 line).
  // EXACT MONEY. These two totals are SAVED (jobs.total_cost_cents / total_price_cents at
  // the save_job call below), so they are authoritative, not display. They previously
  // multiplied in binary floating point, which disagrees with the server's exact numeric
  // `safe_cents_qty` whenever the true product lands on a half cent — e.g. 25c x 0.58 is
  // exactly 14.50, which the server rounds to 15c while Math.round(0.58 * 25) gives 14c.
  // centsTimesQuantity reproduces safe_cents_qty exactly (see money.ts).
  const { totalCostCents, totalPriceCents } = calculateJobChemicalTotals(billedChemRows);
  // Display only: the save keeps storing the planned totals above.
  const sprayedAmounts = useSprayedAmounts({ jobId: isNew ? undefined : id, finished: status === 'completed' || status === 'invoiced',
    office: !isCrew, stockPath: startStockPath, refreshKey: baselineSettleTick });
  const totalAppliedLabel = sprayedAmounts.kind === 'plan' ? 'Total Applied' : 'Planned Total';
  const costCalculatedOnSave = billedChemRows.some((row) => row.cost_from_catalog && !row.customer_supplied);

  // Loader worksheet (#10) — the spray tank is sized by SPRAY VOLUME, not by the
  // sum of chemical gallons. Spray volume = total acres × the carrier rate (gal/
  // acre); loads = ceil(spray volume / tank capacity). The effective capacity is
  // the per-job override (if entered) else the assigned vehicle's capacity_gallons.
  // computeLoaderWorksheet does the per-load split + the Invalid guard (no crash /
  // no wrong number when capacity or carrier rate is missing). The PDF prints from
  // this SAME function, so the on-screen preview and the paper always agree.
  const selectedVehicle = vehicles.find(v => v.id === vehicleId);
  // The assigned vehicle's capacity. If the chosen vehicle IS in the active lookup,
  // its capacity is authoritative (even when null — a real active vehicle with no
  // capacity must NOT borrow some other vehicle's number). Only when the assigned
  // vehicle is ABSENT from the active list (an inactive vehicle still on the saved
  // job) do we fall back to the SAVED job's embedded vehicle, and ONLY when the
  // chosen vehicleId still equals the saved job's vehicle (not after switching to a
  // different vehicle). Otherwise the worksheet would false-trip "enter capacity".
  const assignedVehicleIsInactive = !!vehicleId && !selectedVehicle && vehicleId === savedJobVehicleId;
  const rawAssignedVehicleCapacity = selectedVehicle
    ? (selectedVehicle.capacity_gallons ?? null)
    : (assignedVehicleIsInactive && savedVehicleCapacity ? savedVehicleCapacity.gallons : null);
  const assignedVehicleCapacityUnit = selectedVehicle
    ? (selectedVehicle.capacity_unit ?? null)
    : (assignedVehicleIsInactive && savedVehicleCapacity ? savedVehicleCapacity.unit : null);
  // Only use the vehicle's capacity as the GALLON tank size when its unit measures
  // gallons. A dry spreader rated in lbs/tons can't seed gallon loads — the user
  // supplies a per-job gallon override instead (Codex).
  const assignedVehicleCapacity = isGallonCapacityUnit(assignedVehicleCapacityUnit)
    ? rawAssignedVehicleCapacity
    : null;
  const loaderVesselOptions = useMemo(() => buildLoaderVesselOptions(vehicles), [vehicles]);
  const savedVehicleName = selectedVehicle
    ? selectedVehicle.vehicle_name
    : (assignedVehicleIsInactive && savedVehicleCapacity ? savedVehicleCapacity.name : null);
  // The per-job override: a non-blank value that is NOT a positive number is
  // treated as INVALID (capacity null → the worksheet shows its guard), never as a
  // silent fall-through to the vehicle capacity (Codex). Blank => use the vehicle.
  const overrideCapacity = parseFloat(tankCapacity);
  const overrideIsBlank = tankCapacity.trim() === '';
  const overrideIsValid = !overrideIsBlank && !Number.isNaN(overrideCapacity) && overrideCapacity > 0;
  const effectiveCapacity = overrideIsBlank
    ? (assignedVehicleCapacity ?? null)        // no override → assigned vehicle
    : (overrideIsValid ? overrideCapacity : null); // bad override → invalid (guard)
  const parsedCarrierRate = parseFloat(carrierRateGpa);
  const loaderWorksheet = computeLoaderWorksheet({
    total_acres: totalAcres,
    carrier_rate_gpa: carrierRateGpa.trim() !== '' && !Number.isNaN(parsedCarrierRate) ? parsedCarrierRate : null,
    tank_capacity: effectiveCapacity,
    products: chemRows
      .filter((c) => c.product_id)
      .map((c) => ({
        product_name: c.product_name || 'Product',
        total_quantity: formRowTotal(c.product_name, c.quantity),
        unit: c.unit || null,
      })),
  });

  // The page's first field. The Complete Job form reads the job itself, so its weather uses the first field it shows.
  const firstFieldId = fieldRows.find((r) => r.field_id)?.field_id ?? null;
  const jobFieldCentroid = useFieldCentroid(firstFieldId);
  const [goToBilling, setGoToBilling] = useState(0);

  // Codex #40 re-review P1: the pre-notice idempotency key is intentionally KEPT on
  // a failed send (for retry), but useIdempotencyKey stores it in a ref that
  // survives while JobDetail stays mounted across /jobs/:id navigation. Reset it
  // when the job id changes so a send on a DIFFERENT job can never replay the prior
  // job's cached recipient list / confirm the prior job's rows.
  useEffect(() => {
    preTry.current = null;
    resetPreNoticeKey();
  }, [id, resetPreNoticeKey]);

  // ── Per-field customer-share validation: the rows a save sends must total 100% for each field, and none is half-filled ──
  const fieldSplitProblem = (fieldId: string) => splitProblem(shareRows.filter((s) => s.field_id === fieldId));
  const badSplitField = fieldRows.find((f) => f.field_id && fieldSplitProblem(f.field_id))?.field_id;
  const payersLoadingFields = namedFields(fieldRows, (fieldId) => fieldPayerReads.states.get(fieldId) === 'loading'
    || splitToUseReads.states.get(fieldId) === 'loading');
  const payersNotReadFields = namedFields(fieldRows, (fieldId) => fieldPayerReads.states.get(fieldId) === 'failed');

  // §5: the save gate. WARN mode (default) is a straight pass-through — an over-label rate
  // is flagged on the grid but NEVER blocks the save. BLOCK mode (owner opt-in) opens the
  // admin-override modal (admins only) so the save proceeds only with a LOGGED reason; a
  // non-admin is told to fix the rate (no silent corruption).
  // licenseConfirmed: the expired-license warning was accepted. It skips only that warning, never another check.
  const handleSave = async (licenseConfirmed: boolean) => {
    if (lookupsLoading) {
      toast('error', 'Customers, fields and products are still loading. Try again in a moment.');
      return;
    }
    if (lookupLoadFailures.length > 0) {
      toast('error', `This job's ${lookupLoadFailures.join(', ')} could not be loaded. Retry before saving.`);
      return;
    }
    // §5 (Codex r6): FAIL CLOSED while the guardrail mode / by-id label data are still
    // loading and the mix has products — an early Save must not skip a block-mode override.
    if (chemRows.some((c) => c.product_id) && (!guardrailModeLoaded || !jobLabelsLoaded)) {
      toast('error', 'Checking the label-rate policy — try Save again in a moment.');
      return;
    }
    if (blockedByMissingProduct()) return;
    // FAIL CLOSED on a proven unit mismatch. There is NO admin override here: unlike an
    // over-label rate (a judgement call an admin may own), this line is arithmetically
    // wrong — its quantity is counted in one unit and priced per another, so saving it
    // can only produce a wrong invoice and a wrong applied amount. Blocked for customer-
    // supplied lines too: they bill nothing, but the dose still reaches the applicator's
    // field sheet, and a 16x dose is an over-application hazard in its own right.
    if (chemBillingHazards.size > 0) {
      const [firstIndex, first] = [...chemBillingHazards.entries()][0];
      const name = chemRows[firstIndex]?.product_name
        || allProducts.find((p) => p.id === chemRows[firstIndex]?.product_id)?.product_name
        || 'A chemical line';
      toast('error',
        `${chemBillingHazards.size} chemical line(s) cannot be saved. On the Chemicals tab, "${name}": ` +
        chemHazardText(first, chemRows[firstIndex].quantity, chemRows[firstIndex].unit),
      );
      return;
    }
    if (chemRowDefects.size > 0) {
      const [firstIndex, reason] = [...chemRowDefects.entries()][0];
      const name = chemRows[firstIndex]?.product_name
        || allProducts.find((p) => p.id === chemRows[firstIndex]?.product_id)?.product_name
        || 'A chemical line';
      toast('error',
        `${chemRowDefects.size} chemical line(s) cannot be saved. On the Chemicals tab, ` +
        `"${name}" cannot be saved because ${reason}. Fix it and save again.`,
      );
      return;
    }
    if (guardrailMode === 'block' && guardrailState.overRateCount > 0) {
      if (role !== 'admin') {
        toast('error',
          `${guardrailState.overRateCount} chemical line(s) exceed the product's max label rate ` +
          `(${guardrailState.overRateProducts.join(', ')}). An admin must override to save — ` +
          `lower the rate or ask an admin.`,
        );
        return;
      }
      setOverrideReason('');
      overrideMixRef.current = chemRows;
      setShowOverrideModal(true);
      return;
    }
    await runJobSave(undefined, licenseConfirmed);
  };

  /** Raise the expired-license warning, remembering the mix and any over-label reason it was raised for. */
  const askAboutExpiredLicense = (overrideReasonForAudit?: string) => {
    pendingLicenseSaveRef.current = { reason: overrideReasonForAudit, mix: chemRows };
    setShowLicenseOverrideConfirm(true);
  };

  /** "Assign Anyway": a recipe can finish loading while the warning is open, so the mix on screen is checked again.
   *  An over-label reason counts only for the exact mix it was given for. */
  const confirmExpiredLicense = async () => {
    const pending = pendingLicenseSaveRef.current;
    pendingLicenseSaveRef.current = null;
    setShowLicenseOverrideConfirm(false);
    if (pending?.reason && pending.mix === chemRows) await runJobSave(pending.reason, true);
    else await handleSave(true);
  };

  // §5: admin confirms the block-mode override. The reason is carried INTO the save and the
  // audit row is written only AFTER the save SUCCEEDS, linked to the real saved job id
  // (Codex follow-up P2). Writing it up front orphaned a 'they overrode' row whenever the
  // save then failed (shares ≠ 100%, missing customer, RPC error) and was retried.
  const handleOverrideConfirm = async () => {
    if (!profile) return;
    const reason = overrideReason.trim();
    if (reason === '') { toast('error', 'Enter a reason for the over-label-rate override.'); return; }
    setShowOverrideModal(false);
    setOverrideReason('');
    // A recipe can finish loading while this is open: a reason counts only for the mix it was given for.
    if (overrideMixRef.current !== chemRows) await handleSave(false);
    else await runJobSave(reason);
  };

  // §5: after a SUCCESSFUL save, write the override audit linked to the real saved job id.
  //
  // DELIBERATE TRADE-OFF (owner-directed; do not "fix" to atomic without that direction):
  // the audit is written AFTER the save so a FAILED/retried save never orphans a phantom
  // override row (the bug this replaced). The flip side is that if the save succeeds but
  // THIS insert then fails (RLS/network), the job is already committed and can't be undone
  // client-side. We do NOT swallow it: a LOUD toast + error-level Sentry make the gap
  // visible so an admin can re-record it. True atomicity would require moving the audit
  // INTO the frozen save_job RPC (a server migration) — out of scope for this UI fix.
  const writeOverrideAudit = async (reason: string, savedJobId: string | null) => {
    if (!profile) return;
    const description =
      `Admin override of over-label-rate guardrail (block mode) on job ${jobNumber || savedJobId || 'new'}. ` +
      `Over-rate product(s): ${guardrailState.overRateProducts.join(', ')}. Reason: ${reason}`;
    const logResult = await supabase.from('activity_feed').insert({
      event_type: 'label_rate_override',
      description,
      performed_by: profile.id,
      related_entity_type: 'job',
      related_entity_id: savedJobId,
    });
    if (logResult.error) {
      Sentry.captureException(logResult.error, { level: 'error', extra: { context: 'label_rate_override_log_job', job_id: savedJobId } });
      toast('error', `The job saved, but the over-label-rate override reason could NOT be recorded — tell an admin: ${sanitizeError(logResult.error)}`);
    }
  };

  const runJobSave = async (overrideReasonForAudit?: string, licenseConfirmed = false) => {
    if (sourceReadBlocksJobSave(FIELD_SOURCED_FROM_DB_READY, !isCrew, {
      isNew,
      chemicalSourcesAvailable: chemicalSourceDataAvailable,
      stockPath: jobStockPath,
      vendorListAvailable: sourceVendorsAvailable,
      hasSourceVendorLine: chemRows.some((row) => Boolean(row.source_vendor_id)),
    })) {
      toast('error', 'The job sourcing details could not be loaded. Nothing was saved. Reload the job before saving again.');
      return;
    }
    // Second layer of the billing-hazard guard. handleSave already blocks this and is the
    // only path a user can reach today, but runJobSave is the chokepoint EVERY save funnels
    // through (including the admin over-label-rate override), so the arithmetic guarantee
    // lives here too: no future caller can route around it.
    if (chemBillingHazards.size > 0) {
      toast('error', 'A chemical line is counted in one unit but priced per another — fix the highlighted line before saving.');
      return;
    }
    if (chemRowDefects.size > 0) {
      toast('error', 'A chemical line has a unit or a number that cannot be saved — fix the highlighted line before saving.');
      return;
    }
    // The SUMMED totals get their own gate. Every per-line cents amount is individually
    // safe-integer-checked in chemRowDefects, but a line EXTENSION (cents × quantity) or
    // the sum of extensions can still pass 2^53 − 1, where Number arithmetic silently
    // lands on a neighbouring cent — and centsTimesQuantity now reports its own overflow
    // as NaN for the same reason. Either way these two numbers are about to be SAVED as
    // jobs.total_cost_cents / total_price_cents, so a total that is not an exact integer
    // is refused, never rounded. (Codex Medium, 2026-08-24)
    if (!Number.isSafeInteger(totalCostCents) || !Number.isSafeInteger(totalPriceCents)) {
      toast('error', 'The job total is too large to save exactly — check the chemical quantities and per-unit amounts for a typo.');
      return;
    }
    if (!customerId) { toast('error', 'Customer is required'); return; }
    if (!jobDate) { toast('error', 'Job date is required'); return; }
    if (payersLoadingFields.length > 0) {
      toast('error', `Loading billing information for ${payersLoadingFields.join(', ')}. Please wait before saving.`);
      return;
    }
    if (payersNotReadFields.length > 0) {
      toast('error', payersNotReadMessage(payersNotReadFields, true));
      return;
    }
    const badSplit = badSplitField && fieldSplitProblem(badSplitField);
    if (badSplit) {
      toast('error', splitProblemMessage(namedFields(fieldRows, (fieldId) => fieldId === badSplitField)[0], badSplit));
      return;
    }

    // #10: validate the loader-worksheet numbers BEFORE saving (don't silently
    // drop a value). A present-but-out-of-range value is rejected here with a
    // clear message — otherwise the post-save direct .update() would clear the
    // previously-saved value (or be rejected by the CHECK). Blank stays allowed
    // (it clears intentionally). Mirrors the mass-edit loaderInputsValid guard.
    // Only a changed value is checked: an older stored value the server would now refuse must not block a notes-only save.
    if (refuseBadLoaderInputs()) return;

    // B5 license gate pre-check — only when assigning or CHANGING the applicator.
    if (!licenseConfirmed && applicatorId && applicatorId !== (savedApplicatorId || '')) {
      const st = getLicenseStatus(licensesByProfile[applicatorId] || []);
      if (st.status === 'expired') {
        // §5: stash the label-override reason so confirming the license modal still
        // records the audit (confirmExpiredLicense reads it back). This site
        // needs no staleness gate: nothing above it in runJobSave awaits, and handleSave
        // reaches runJobSave without awaiting either, so it runs in the click's own tick
        // and the route cannot have moved underneath it. The post-await twin in
        // performSave's catch is the one that can go stale, and it is gated there.
        // #3541: a warning anyone who can save the job may continue past, not an admin-only block.
        askAboutExpiredLicense(overrideReasonForAudit);
        return;
      }
    }

    // After the license warning, which may stay open while they load: the reload that follows a save would wipe them.
    if (loadingRecipe || loadingProgram) {
      toast('error', 'Products are still loading into this job. Try Save again in a moment.');
      return;
    }
    await performSave(licenseConfirmed, overrideReasonForAudit);
  };

  /** Toasts and returns true when a CHANGED loader number is out of range (#10). performSave checks
   *  it too, since the expired-license "Assign Anyway" path calls performSave directly (#2174). */
  const refuseBadLoaderInputs = (): boolean => {
    const loaderBase = isNew ? { carrier: '', capacity: '' } : savedLoaderRef.current;
    const loaderError = (carrierRateGpa !== loaderBase.carrier ? loaderNumberError(carrierRateGpa, 'carrier') : null)
      ?? (tankCapacity !== loaderBase.capacity ? loaderNumberError(tankCapacity, 'capacity') : null);
    if (loaderError) toast('error', `${loaderError} Fix it on the Loader Worksheet tab (or clear it).`);
    return loaderError !== null;
  };

  /** Assign the applicator after the expired-license warning was confirmed (B5, #3541). */
  const assignWithOverride = async (jobId: string) => {
    // One key per job, applicator and confirmed-assign count: an exact retry reuses it, a different pick gets its own.
    const assignScope = fingerprintIntentPayload([jobId, applicatorId]);
    if (lastAssignScopeRef.current && lastAssignScopeRef.current !== assignScope) assignIdem.resetKeyFor(lastAssignScopeRef.current);
    lastAssignScopeRef.current = assignScope;
    const { data, error } = await supabase.rpc('assign_job_applicator', {
      p_job_id: jobId,
      p_applicator_id: applicatorId,
      p_license_override: true,
      p_performed_by: profile!.id,
      p_idempotency_key: assignIdem.getKeyFor(assignScope),
    });
    if (error) throw error;
    assertRpcResult(data, 'assign_job_applicator');
    assignIdem.resetKeyFor(assignScope);
  };

  // U13 (#15-21/#111): open the Dispatch Board wizard SCOPED to just this job's
  // locations, pre-selected. Requires a SAVED, non-dirty job — the wizard needs
  // real job_fields.id values (only exist after save_job has run), and any
  // unsaved edit could change which locations should be offered.
  const openDispatchWizard = async () => {
    if (isNew || !id) {
      toast('error', 'Save the job before dispatching its locations.');
      return;
    }
    if (isDirty) {
      toast('error', 'Save the job before dispatching its locations — the wizard must match the saved record.');
      return;
    }
    setDispatchWizardLoading(true);
    try {
      const [jfRes, dispatchRes] = await Promise.all([
        supabase
          .from('job_fields')
          .select('id, acres_to_treat, field:fields(field_name)')
          .eq('job_id', id)
          .order('sort_order'),
        supabase
          .from('job_location_dispatches')
          .select('job_field_id, applicator_id, crew_id')
          .eq('job_id', id)
          .eq('dispatch_status', 'dispatched'),
      ]);
      if (jfRes.error) throw jfRes.error;
      if (dispatchRes.error) throw dispatchRes.error;

      type JfRow = { id: string; acres_to_treat: number | null; field?: { field_name?: string } | null };
      const jfRows = (jfRes.data || []) as JfRow[];
      if (jfRows.length === 0) {
        toast('error', 'This job has no field locations to dispatch — add a location on the Locations tab first.');
        setDispatchWizardLoading(false);
        return;
      }

      type DispatchRow = { job_field_id: string; applicator_id: string | null; crew_id: string | null };
      const currentByField = new Map<string, DispatchRow>();
      ((dispatchRes.data || []) as DispatchRow[]).forEach((d) => currentByField.set(d.job_field_id, d));

      const customerName = customers.find((c) => c.id === customerId)?.farm_name || 'Customer';
      // U13 (Codex R2 #3): legacy fallback — a saved job can carry a whole-job
      // jobs.applicator_id with NO per-location dispatch rows yet (assigned
      // before the U13 triggers landed; no backfill). Treat that applicator as
      // each such location's current assignee so the "Currently: X" chip
      // renders and the steal-confirmation still fires when reassigning away
      // from them. The wizard only opens on a NON-DIRTY job, so
      // savedApplicatorId is the authoritative saved value.
      const jobLevelAssignee: DispatchLocation['currentAssignee'] = savedApplicatorId
        ? {
            kind: 'applicator',
            id: savedApplicatorId,
            name: applicators.find((ap) => ap.id === savedApplicatorId)?.full_name || 'Unknown applicator',
          }
        : null;
      const locs: DispatchLocation[] = jfRows.map((jf) => {
        const d = currentByField.get(jf.id);
        let currentAssignee: DispatchLocation['currentAssignee'] = null;
        if (d?.applicator_id) {
          const a = applicators.find((ap) => ap.id === d.applicator_id);
          currentAssignee = { kind: 'applicator', id: d.applicator_id, name: a?.full_name || 'Unknown applicator' };
        } else if (d?.crew_id) {
          const c = groundCrews.find((gc) => gc.id === d.crew_id);
          currentAssignee = { kind: 'crew', id: d.crew_id, name: c?.name || 'Unknown crew' };
        } else {
          currentAssignee = jobLevelAssignee;
        }
        return {
          jobFieldId: jf.id,
          jobId: id,
          jobNumber,
          customerName,
          fieldName: jf.field?.field_name || 'Field',
          acres: jf.acres_to_treat ?? null,
          currentAssignee,
        };
      });
      setDispatchWizardLocations(locs);
      setDispatchWizardOpen(true);
    } catch (err) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'open_job_dispatch_wizard', jobId: id } });
      toast('error', 'Could not load this job’s locations for dispatch — try again.');
    }
    setDispatchWizardLoading(false);
  };

  const performSave = async (licenseOverride: boolean, overrideReasonForAudit?: string) => {
    if (sourceReadBlocksJobSave(FIELD_SOURCED_FROM_DB_READY, !isCrew, {
      isNew,
      chemicalSourcesAvailable: chemicalSourceDataAvailable,
      stockPath: jobStockPath,
      vendorListAvailable: sourceVendorsAvailable,
      hasSourceVendorLine: chemRows.some((row) => Boolean(row.source_vendor_id)),
    })) {
      toast('error', 'The job sourcing details could not be loaded. Nothing was saved. Reload the job before saving again.');
      return;
    }
    // Crew/loader values as loaded when Save was clicked: a reload during the save must not make an untouched value look edited.
    const loaderBaseAtSave = isNew ? { groundCrewId: '', carrier: '', capacity: '' } : { ...savedLoaderRef.current };
    const versionAtSave = isNew ? null : loadedJobVersionRef.current;
    // Bound to the route this save STARTED on — see captureRouteEpoch. Captured here
    // rather than in handleSave because the expired-license override path calls
    // performSave directly, and this is where the save actually begins. The job row is
    // written for `id` either way; what this gates is the UI/form state afterwards.
    const stillOnThisJob = captureRouteEpoch();
    // This belongs inside performSave, before any state change or payload/RPC work: the
    // expired-license override calls this function directly and must not bypass the same
    // finite, non-negative acreage boundary. Intentional blanks retain the established
    // payload meaning 0.
    const hasInvalidFieldAcres = fieldRows.some((field) => {
      const rawAcres = field.acres_to_treat.trim();
      if (rawAcres === '') return false;
      const parsedAcres = parseFloat(rawAcres);
      return !Number.isFinite(parsedAcres) || parsedAcres < 0;
    });
    if (hasInvalidFieldAcres) {
      toast('error', 'Field acreage must be a finite, non-negative number. Correct the acreage and save again.');
      return;
    }
    if (fieldRows.some((field) => !fieldAcresSurvivesSave(field.acres_to_treat))) {
      toast('error', 'Field acreage would lose precision when saved. Enter acreage that can be saved unchanged and try again.');
      return;
    }
    // Before save_job, so a refused loader number never lets the main save commit alone.
    if (refuseBadLoaderInputs()) return;

    // Fail closed: without the version read at load, save_job could not tell a newer change from none.
    if (!isNew && !versionAtSave) {
      toast('error', 'This page could not check whether the job is current. Nothing was saved. Reload the page, then save again.');
      return;
    }

    setSaving(true);
    try {
      // One decision for the marker and the line sources: batch save_job refuses a batch save without both.
      const sourceAwareSave = vendorSourcingOn && chemicalSourceDataAvailable;
      const payload = {
        // save_job refuses JOB_CHANGED_SINCE_LOADED when the job no longer matches this (20270302160000).
        ...(versionAtSave ? { expected_version: versionAtSave } : {}),
        ...(sourceAwareSave ? { chemicals_source_aware: true } : {}),
        customer_id: customerId,
        job_date: jobDate,
        scheduled_time: scheduledTime || null,
        applicator_id: overrideSaveApplicatorId({ licenseOverride, isNew, applicatorId, savedApplicatorId }),
        vehicle_id: vehicleId || null,
        recipe_id: recipeId || null,
        application_service_id: applicationServiceId,
        notes: notes || null,
        batch_id: batchId || null,
        total_acres: totalAcres,
        total_cost_cents: totalCostCents,
        total_price_cents: totalPriceCents,
        // Field-app parity #1: scheduling + memo fields.
        call_date: callDate || null,
        date_proposed: dateProposed || null,
        time_proposed: timeProposed || null,
        schedule_date: scheduleDate || null,
        date_expires: dateExpires || null,
        consultant_id: consultantId || null,
        loader_comment: loaderComment || null,
        additional_info: additionalInfo || null,
        internal_memo: internalMemo || null,
        // Per-field customer shares (only fields that have explicit shares).
        field_shares: sharesForSave(shareRows),
      };

      const fieldsPayload = fieldRows.map((f, i) => ({
        field_id: f.field_id,
        acres_to_treat: parseFloat(f.acres_to_treat) || 0,
        planted_acres: f.planted_acres || null,
        crop: f.crop || null,
        strip: f.strip || null,
        pests: f.pests || null,
        sort_order: i,
      }));

      const chemsPayload = buildJobChemicalsPayload(billedChemRows, sourceAwareSave)
        .map((chemical) => ({ ...chemical, id: chemical.id ?? null }));

      const newAssigneeIsApplicator = applicators.some((p) => p.id === applicatorId && p.role === 'applicator');
      // Mirrors the trigger's role='applicator' + active guard; the picker is active-only, so we never notify about a displacement that didn't happen.
      const isWholeJobApplicatorReassign = !isNew && !!applicatorId && applicatorId !== savedApplicatorId && newAssigneeIsApplicator;
      const newApplicatorId = applicatorId || null;
      const custNameForNotify = customers.find((c) => c.id === customerId)?.farm_name || 'Unknown';
      let displacedApplicatorIds: string[] = [];
      // This pre-save snapshot is not atomic with save; concurrent dispatch edits or a retry-after-commit can mis-target advisory notifications.
      // That best-effort window is accepted because notifications are advisory and the server data remains correct.
      if (isWholeJobApplicatorReassign) {
        try {
          const dispRes = await supabase
            .from('job_location_dispatches')
            .select('applicator_id')
            .eq('job_id', id!)
            .eq('dispatch_status', 'dispatched')
            .not('applicator_id', 'is', null);
          if (dispRes.error) throw dispRes.error;
          displacedApplicatorIds = [...new Set(
            (dispRes.data || [])
              .map((r) => r.applicator_id)
              .filter((aid): aid is string => !!aid),
          )];
        } catch (snapshotErr) {
          Sentry.captureException(toSentryError(snapshotErr), { extra: { context: 'snapshot_displaced_dispatchees' } });
        }
      }

      let displacementCommitted = false;
      // A2: fire as soon as a displacement commits so no later fallible sub-step or
      // early return can silently drop the split-assignee un-dispatch notices.
      const notifyDisplacedApplicators = (savedJobId: string) => {
        if (!isWholeJobApplicatorReassign || !displacementCommitted) return;
        const notified = new Set<string>();
        if (newApplicatorId) notified.add(newApplicatorId);
        if (savedApplicatorId) notified.add(savedApplicatorId);
        if (profile?.id) notified.add(profile.id);
        for (const idToNotify of displacedApplicatorIds) {
          if (notified.has(idToNotify)) continue;
          notified.add(idToNotify);
          void notifyApplicatorUndispatched(idToNotify, jobNumber || '', custNameForNotify, savedJobId);
        }
      };

      // save_job binds the key to the request. A new job keeps one key until confirmed, so an edited retry after a
      // lost reply is refused with the committed job, which the catch below opens; an edit to an existing job gets a
      // key per exact payload, since re-applying an edit to the same job is harmless.
      const saveScope = isNew ? 'new' : fingerprintIntentPayload([id, payload, fieldsPayload, chemsPayload]);
      if (lastJobSaveScopeRef.current && lastJobSaveScopeRef.current !== saveScope) saveJobIdem.resetKeyFor(lastJobSaveScopeRef.current);
      lastJobSaveScopeRef.current = saveScope;
      const { data, error } = await supabase.rpc('save_job', {
        p_job_id: (isNew ? null : id) as string,
        p_job_payload: payload,
        p_fields: fieldsPayload,
        p_chemicals: chemsPayload,
        p_performed_by: profile!.id,
        p_idempotency_key: saveJobIdem.getKeyFor(saveScope),
      });

      if (error) throw error;
      if (isWholeJobApplicatorReassign && !licenseOverride) {
        displacementCommitted = true;
        notifyDisplacedApplicators(id as string);
      }
      const result = assertRpcResult<SaveJobResult>(data, 'save_job');
      saveJobIdem.resetKeyFor(saveScope);
      const savedJobIdForNotify = isNew ? result.job_id : (id as string);

      // Fires HERE — at the commit point — not on the success path further down, because two
      // fallible sub-writes below (the crew/loader .update() and the override applicator
      // assignment) each toast 'Job created, but …' and RETURN. The job row has already
      // committed on those paths, so ending there left a job booked for a possibly
      // over-limit customer with NO operator warning and, worse, no notifyCreditLimitExceeded
      // -> notifyAdmins row. A credit control that leaves no trace is absent, not weakened.
      // (Pre-existing: neither exit ever reached the check, on main before #611 either.)
      //
      // Placed above every exit rather than repeated at each one: one call site cannot
      // double-fire and cannot be forgotten when a third exit is added. Same reasoning as
      // notifyDisplacedApplicators above, and the same shape QuoteBuilder already uses.
      //
      // UNGATED by stillOnThisJob() — it touches NO JobDetail state and writes a durable row
      // (#611 / CRX-ENTITY-003). Fire-and-forget: warnIfOverCreditLimit swallows its own
      // errors, so it can never break the save that already committed.
      //
      // CREATE ONLY, deliberately. check_customer_credit_limit sums the customer's UNPAID
      // INVOICES (migration 20260712130000) — jobs are not invoices, so an UPDATE cannot
      // change the figure it computes. Running it per-update would mint a duplicate admin
      // notification on every save for an over-limit customer and train admins to ignore it.
      if (isNew) {
        void warnIfOverCreditLimit(customerId, toast);
      }

      // A retry after a lost reply: save_job returned the first save's stored result and wrote nothing. The crew/loader
      // and override-applicator follow-ups below are not version-checked and could overwrite a newer change, so they
      // are skipped and the job is reloaded instead (Sol round 12, 20270302160000).
      if (result.replayed) {
        // The first attempt's lost reply never reached the logger below.
        if (profile) logActivity({ event: isNew ? 'job_created' : 'job_updated', description: isNew ? `Job created for ${customers.find(c => c.id === customerId)?.farm_name}` : `Job ${jobNumber} updated`, performedBy: profile.id });
        if (overrideReasonForAudit) {
          await writeOverrideAudit(overrideReasonForAudit, isNew ? result.job_id : (id || null));
        }
        if (stillOnThisJob()) {
          toast('info', `${isNew ? 'Job created' : 'Job saved'}. The page reloaded it: check the crew, loader and applicator, and change them again if needed.`);
          setIsDirty(false);
          if (isNew) {
            skipUnsavedPromptRef.current = true;
            navigate(`/jobs/${result.job_id}`);
          } else {
            await fetchJob();
          }
        }
        setSaving(false);
        return;
      }

      // Field-app parity #6 + #10: persist the ground crew AND the loader-worksheet
      // inputs (carrier rate + per-job tank-capacity override) via a direct
      // .update(). save_job's contract is frozen (6 args, one overload) and never
      // touches these columns, so this dedicated write is safe — it won't be
      // clobbered on the next save. RLS gates it to admin/sales_rep. Blank numeric
      // inputs persist as NULL (the worksheet then shows its "enter …" guard state).
      // A failure here is reported at the end: it must not drop the applicator assignment, notices or audit below.
      let crewFailure: string | null = null;
      {
        const savedJobId = isNew ? result.job_id : id!;
        // handleSave already BLOCKS an out-of-range value before we get here (same range edit_jobs
        // enforces), so these only ever see a blank or a valid number.
        const carrierVal = carrierRateGpa.trim() !== '' ? Number(carrierRateGpa.trim()) : null;
        const capacityVal = tankCapacity.trim() !== '' ? Number(tankCapacity.trim()) : null;
        // FIX 2 (Wave 2b): wrap this crew/loader sub-write in its OWN try/catch.
        // save_job has already INSERTED the row and the idempotency key was reset
        // above. If this separate write then fails (e.g. ground_crew_id FK
        // rejected because the crew was deleted by another user), the outer catch
        // would toast but NOT navigate — leaving an isNew user on /jobs/new with
        // isDirty still true. A retry there mints a FRESH idempotency key and
        // save_job INSERTS A SECOND job (silent duplicate → duplicate-invoicing
        // risk). Instead the save carries on, ends on the SAVED job with a message, and
        // any retry edits the existing row rather than inserting again.
        try {
          // #1979: through edit_jobs; a skipped job (e.g. invoiced) counts as not saved.
          // Only the values the user changed are sent, so an untouched older value is left as it is.
          const base = loaderBaseAtSave;
          const crewChanges: EditJobsChanges = {};
          if (groundCrewId !== base.groundCrewId) crewChanges.ground_crew_id = groundCrewId || null;
          if (carrierRateGpa !== base.carrier) crewChanges.carrier_rate_gpa = carrierVal;
          if (tankCapacity !== base.capacity) crewChanges.loader_tank_capacity = capacityVal;
          if (Object.keys(crewChanges).length > 0) {
            const crewResult = await editJobs({
              jobIds: [savedJobId], changes: crewChanges, performedBy: profile!.id,
            });
            if (crewResult.skipped.length > 0) {
              crewFailure = `the crew/loader settings did not save: ${summarizeEditJobs(crewResult)}`;
              throw new Error(crewFailure);
            }
          }
        } catch (crewErr) {
          Sentry.captureException(toSentryError(crewErr), { extra: { context: 'job_crew_loader_after_save' } });
          crewFailure ??= 'the crew/loader settings did not save — adjust them on this page.';
        }
      }

      const assignsAfterSave = shouldReassignApplicatorAfterSave({ licenseOverride, applicatorId, savedApplicatorId });
      if (assignsAfterSave) {
        try {
          await assignWithOverride(isNew ? result.job_id : id!);
          if (isWholeJobApplicatorReassign) {
            displacementCommitted = true;
            notifyDisplacedApplicators(savedJobIdForNotify);
          }
        } catch (assignErr) {
          Sentry.captureException(toSentryError(assignErr), { extra: { context: 'assign_job_applicator_after_save' } });
          toast('error', (isNew
            ? 'Job created, but the override applicator assignment failed — assign the applicator from this page.'
            : 'Job saved, but the override applicator change failed — retry the applicator assignment.')
            + (crewFailure ? ` Also, ${crewFailure}` : ''));
          // §5: the job + over-label mix DID commit (only the applicator reassign failed),
          // so still record the override audit linked to the saved job before bailing.
          if (overrideReasonForAudit) {
            await writeOverrideAudit(overrideReasonForAudit, isNew ? result.job_id : (id || null));
          }
          if (stillOnThisJob()) {
            setIsDirty(false);
            if (isNew) {
              skipUnsavedPromptRef.current = true;
              navigate(`/jobs/${result.job_id}`);
            } else {
              await fetchJob();
            }
          }
          setSaving(false);
          return;
        }
      }

      if (profile) logActivity({ event: isNew ? 'job_created' : 'job_updated', description: isNew ? `Job created for ${customers.find(c => c.id === customerId)?.farm_name}` : `Job ${jobNumber} updated`, performedBy: profile.id });

      // §5: the job + chemicals committed — NOW write the block-mode override audit, linked
      // to the real saved job id. Reached only on a SUCCESSFUL save, so a failed/retried
      // save leaves NO orphan override row. (Codex follow-up P2.)
      if (overrideReasonForAudit) {
        await writeOverrideAudit(overrideReasonForAudit, isNew ? result.job_id : (id || null));
      }

      // U12: notify the assigned applicator on dispatch / reschedule / undispatch.
      // Best-effort (each notify* fn swallows its own errors into Sentry via
      // logNotificationFailure) — never blocks the save that already committed.
      // Applicators previously got NO notification at all for any of these three
      // (verified: no notify*/createNotification call existed around this save
      // path before U12).
      if (newApplicatorId && newApplicatorId !== savedApplicatorId) {
        void notifyApplicatorDispatched(newApplicatorId, jobNumber || '', custNameForNotify, jobDate, savedJobIdForNotify);
      } else if (newApplicatorId && newApplicatorId === savedApplicatorId && jobDate !== savedJobDate) {
        void notifyApplicatorRescheduled(newApplicatorId, jobNumber || '', custNameForNotify, jobDate, savedJobIdForNotify);
      }
      if (savedApplicatorId && savedApplicatorId !== newApplicatorId) {
        void notifyApplicatorUndispatched(savedApplicatorId, jobNumber || '', custNameForNotify, savedJobIdForNotify);
      }

      // U12 Codex R5 #1: a reschedule must ALSO reach the active PER-LOCATION
      // dispatch assignees, not just the legacy jobs.applicator_id (the branches
      // above never see wizard-dispatched applicators). Fetch this job's active
      // ('dispatched') applicator rows, dedupe, and skip anyone already covered:
      // the legacy applicator (notified above — the dispatched notice carries the
      // new date too) and the saver themselves. Best-effort like the others —
      // each notify* self-swallows; a fetch failure only logs to Sentry and never
      // blocks the already-committed save. Skipped for a brand-new job (its id
      // was just minted — no dispatch rows can exist). RLS: the saver here is an
      // office role (the save UI is isEditable-gated), which reads all rows.
      if (!isNew && jobDate !== savedJobDate) {
        void (async () => {
          try {
            const dispRes = await supabase
              .from('job_location_dispatches')
              .select('applicator_id')
              .eq('job_id', savedJobIdForNotify)
              .eq('dispatch_status', 'dispatched')
              .not('applicator_id', 'is', null);
            if (dispRes.error) throw dispRes.error;
            const notified = new Set<string>();
            if (newApplicatorId) notified.add(newApplicatorId);
            if (profile?.id) notified.add(profile.id);
            for (const r of (dispRes.data || []) as { applicator_id: string | null }[]) {
              if (!r.applicator_id || notified.has(r.applicator_id)) continue;
              notified.add(r.applicator_id);
              void notifyApplicatorRescheduled(r.applicator_id, jobNumber || '', custNameForNotify, jobDate, savedJobIdForNotify);
            }
          } catch (notifyErr) {
            Sentry.captureException(toSentryError(notifyErr), { extra: { context: 'notify_dispatchees_rescheduled' } });
          }
        })();
      }

      // CRX-ENTITY-003. An earlier round of this PR gated this WHOLE block on
      // stillOnThisJob(). That was too wide: the reasoning only ever applied to the
      // statements that touch THIS page. The row COMMITS regardless, so gating the
      // acknowledgement of a CREATE traded a visible wrong (yanked onto the new job) for
      // a silent one (a job exists and nobody was told) — and a component-local
      // idempotency key dies on unmount, so the operator's retry mints a DUPLICATE job.
      //
      // The partition test, stated precisely so it does not over-generalise. Ungate a
      // statement only when BOTH hold: it touches no page state, AND it carries information
      // the operator cannot otherwise recover. Both halves are load-bearing. The
      // 'Job started' / 'Job completed' / 'Job cancelled' / invoice-created toasts further
      // down touch no page state either and stay GATED on purpose: their RPCs refuse a
      // replay (complete_job requires in_progress; transfer_job_to_invoice refuses
      // 'Job already invoiced'), so a retry there yields an explanatory error, not a
      // duplicate row. save_job with p_job_id NULL is the ONE site where the retry
      // silently duplicates, which is what makes its receipt load-bearing rather than
      // merely courteous.
      const onThisJob = stillOnThisJob();

      if (crewFailure) {
        const assigned = assignsAfterSave ? ' and the applicator was assigned' : '';
        toast('error', onThisJob
          ? `${isNew ? 'Job created' : 'Job saved'}${assigned}, but ${crewFailure}`
          : 'A job was saved, but its crew/loader settings did not save — open it from the Job Schedule and adjust them.');
      } else if (isNew) {
        // UNGATED — the create receipt. For a CREATE there is no record on screen to fall
        // back on, so this toast is the only evidence the job exists. A late arrival names
        // the CUSTOMER so it cannot be misread as a confirmation about whatever job is on
        // screen now: SaveJobResult carries only { job_id } (:199), so the farm name already
        // in this closure is the most identifying thing available without another round trip.
        const createdForFarm = customers.find((c) => c.id === customerId)?.farm_name;
        toast('success', onThisJob
          ? 'Job created'
          : `Job for ${createdForFarm || 'this customer'} created — find it in the jobs list`);
      } else if (onThisJob) {
        // GATED — for an UPDATE the record is already known to exist, so a late "Job saved"
        // carries no receipt, only the false impression that the job now on screen saved.
        toast('success', 'Job saved');
      }

      // GATED — every statement below lands on THIS page. A stale success must not clear
      // the CURRENT job's dirty flag, refetch over it, or navigate the operator off the
      // job they are now editing and onto the one they left.
      if (onThisJob) {
        setIsDirty(false);
        setSavedApplicatorId(applicatorId || null);
        setSavedJobDate(jobDate);

        if (isNew) {
          skipUnsavedPromptRef.current = true;
          navigate(`/jobs/${result.job_id}`);
        } else {
          await fetchJob();
        }
      }
    } catch (err: unknown) {
      const mappedSaveError = jobSaveErrorMessage(err);
      // Race: licenses changed since page load and the DB trigger fired.
      if (hasRpcCode(err, RpcErrorCodes.LICENSE_EXPIRED)) {
        // Same gate as the success path above, and for a sharper reason. This rejection can
        // land AFTER the operator has moved to another job, and the prompt it raises is not
        // cosmetic: confirming it calls performSave(true) from the CURRENT render, which
        // saves whatever job is on screen NOW through the administrative license-override
        // path — writing an override audit that reads as a deliberate override of a job
        // nobody overrode. The six sibling sites in this handler were gated in an earlier
        // round and this one was missed; a partly-gated handler is the same defect.
        // (Codex CRX-SEC-002.)
        if (stillOnThisJob()) {
          // §5: the save was rejected (LICENSE_EXPIRED) — NOTHING committed — so carry the
          // label-override reason into the license-override retry to record the audit then.
          askAboutExpiredLicense(overrideReasonForAudit);
        }
      // `err instanceof Error && err.message.includes('SHARE_NOT_100')` was dead
      // on arrival here: save_job's refusal arrives as a plain PostgREST object,
      // so the guard never matched a real refusal and this friendly message never
      // fired. hasRpcCode() reads object-shaped errors, so it now does.
      } else if (hasRpcCode(err, RpcErrorCodes.JOB_CHANGED_SINCE_LOADED)) {
        // #2188: a job deleted meanwhile reloads read-only; any other change keeps the edits until the user reloads.
        const { data: gone } = await supabase.from('jobs').select('deleted_at').eq('id', id!).maybeSingle();
        if (gone?.deleted_at && stillOnThisJob()) {
          toast('info', 'Not saved: this job was deleted.');
          await fetchJob();
        } else if (stillOnThisJob()) {
          toast('error', JOB_CHANGED_SINCE_LOADED_MESSAGE);
        }
      } else if (hasRpcCode(err, RpcErrorCodes.SHARE_NOT_100)) {
        toast('error', "Each field's customer shares must total 100%.");
      } else if (mappedSaveError) {
        if (stillOnThisJob()) toast('error', mappedSaveError);
      } else if (isNew && typeof getIdempotencyMismatchResult(err, 'save_job')?.job_id === 'string') {
        // An edited retry after a lost reply: the first save already created this job, so open it
        // instead of leaving the form where a reload would mint a new key and create a second job.
        saveJobIdem.resetKeyFor('new');
        if (stillOnThisJob()) {
          toast('warning', 'An earlier save already created this job. Opening it now; re-apply any later edits there.');
          skipUnsavedPromptRef.current = true;
          navigate(`/jobs/${getIdempotencyMismatchResult(err, 'save_job')!.job_id as string}`);
        }
      } else {
        Sentry.captureException(toSentryError(err), { extra: { context: 'save_job' } });
        toast('error', sanitizeError(err));
      }
    }
    setSaving(false);
  };

  const handleStart = async () => {
    if (!profile || !id) return;
    const stillOnThisJob = captureRouteEpoch();
    setStarting(true);
    try {
      // One key per job: a key left by another job's lost reply must not be replayed for this one.
      const idemKey = startJobIdem.getKeyFor(id);
      const { data, error } = await supabase.rpc('start_job', {
        p_job_id: id,
        p_performed_by: profile.id,
        p_idempotency_key: idemKey,
      });
      if (error) throw error;
      assertRpcResult(data, 'start_job');
      startJobIdem.resetKeyFor(id);
      logActivity({ event: 'job_started', description: `Job ${jobNumber} started`, performedBy: profile.id });
      // The start committed and the activity log above records it either way. Everything
      // below writes to whatever job is on screen NOW: a success toast, and a refetch that
      // reinstalls this job's server state over the form — discarding the operator's
      // unsaved edits on the job they actually moved to. Its three neighbours
      // (handleComplete, handleCancelJob, handleTransferToInvoice) were gated in round 4
      // and this one was missed, even though the routeIdRef comment at the top of this
      // file names handleStart as an example of the very shape it guards against.
      // A -> B -> A defeats the other two operands here: routeIdRef is back to A so
      // fetchJob's entry check passes, and fetchJob mints its own CURRENT ticket with
      // ++ so the ticket check certifies it too. Only a route-COMMIT count rejects it.
      // (Codex CRX-SEC-003.)
      if (stillOnThisJob()) {
        toast('success', 'Job started');
        await fetchJob();
      }
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'start_job' } });
      // A refusal that lands after the user opened another job names the job it belongs to (jobNumber is the clicked job's).
      toast('error', stillOnThisJob() ? sanitizeError(err) : `Job ${jobNumber}: ${sanitizeError(err)}`);
    }
    setStarting(false);
  };

  // Start's per-job key is kept after a lost reply, so a repeat Start replays its saved result instead of refusing (Sol r1).
  const startForCompletion = async () => {
    const stillOnThisJob = captureRouteEpoch();
    const before = startedInForm.current;
    startedInForm.current = true; // also when no answer comes; only a refusal takes it back
    const { data, error } = await supabase.rpc('start_job', {
      p_job_id: id!,
      p_performed_by: profile!.id,
      p_idempotency_key: startJobIdem.getKeyFor(id!),
    });
    if (error) {
      if (stillOnThisJob() && isDefinitiveRpcRejection(error)) startedInForm.current = before;
      throw error;
    }
    const result = assertRpcResult<{ already_started?: boolean }>(data, 'start_job');
    startJobIdem.resetKeyFor(id!);
    // The page must not go on saying Scheduled if the completion then stops. Leaving the form reads the job again.
    if (stillOnThisJob()) setStatus('in_progress');
    return { alreadyStarted: result.already_started === true };
  };

  const reportCompletionFailure = (err: unknown, attempt: CompletionAttempt, stillHere: boolean, unanswered: boolean) => {
    // Someone who moved on is still told, with the job named.
    const progress = attempt.startedHere === 'maybe' ? 'The job was not completed, but it may have been started. '
      : attempt.startedHere ? `The job was started${unanswered ? '' : ' but not completed'}. ` : '';
    const started = `${stillHere ? '' : `Job ${jobNumber}: `}${progress}`;
    if (err instanceof CompletionReviewChangedError) {
      toast('warning', started + err.message);
      return;
    }
    Sentry.captureException(toSentryError(err), { extra: { context: 'complete_job' } });
    // U12 Codex R5 #2: same translation as FieldView — a dispatch-only
    // applicator on a SPLIT job gets the RPC's raw authorization rejection;
    // explain the business reason instead. sanitizeError reads PostgREST's plain error
    // objects too, and maps the replay-binding refusal codes to plain English.
    const completeMsg = sanitizeError(err);
    toast('error', completeMsg.includes('Not authorized to complete this job')
      ? `${started}This job is split with another applicator or crew — the office will complete and close it.`
      : `${started}${completeMsg}${unanswered && !stillHere ? ' It may already be completed. Open the job to check.' : ''}`);
  };

  // Finished or cancelled, or a repeated request refused: show the job as it is now. A first request refused: read the acres again.
  const showJobAfterRefusal = (err: unknown, sentAndRefused: boolean, repeated: boolean): Promise<unknown> | undefined => {
    if ((err instanceof CompletionReviewChangedError && err.closed) || (sentAndRefused && repeated)) {
      closeCompleteForm();
      return fetchJob();
    }
    if (sentAndRefused) void completionAcres.load();
    return undefined;
  };

  // The start can have changed who pays, so the page reads the job again. What was typed in the form stays for the next try: a read
  // replaces it only with saved details.
  const leaveCompleteForm = () => {
    closeCompleteForm();
    if (!startedInForm.current) return;
    startedInForm.current = false;
    setLoading(true); // nothing can be typed that the answer would overwrite
    void fetchJob();
  };
  const closeCompleteForm = () => {
    completionAcres.close();
    completionWeather.stop();
    setShowCompleteModal(false);
  };

  const handleComplete = async () => {
    const acres = completionAcres.checked;
    // Checked again here: the server fills a field left out with its planned acres.
    const { sprayedOn } = completionAcres;
    if (completionInFlight.current || !acres || !sprayedOn || Object.keys(acres.errors).length > 0) return;
    completionInFlight.current = true;
    const stillOnThisJob = captureRouteEpoch();
    const attempt: CompletionAttempt = { startedHere: false };
    let sent: CompleteJobRequest | null = null;
    // One key per job: the server binds this key to its request, so edited details after a lost reply are refused with the committed result.
    const completeScope = id ?? '';
    setCompleting(true);
    try {
      // #68: after-the-fact completion — the office is recording a job that was
      // already sprayed. complete_job requires status 'in_progress', so if the job
      // is still 'scheduled' start it first (chained) to skip the click-wait-click
      // Start→Complete dance. Timing is approximate; a start/end-time field on the
      // modal is the nicer follow-up the review noted.
      // #3439: ask the database, not the screen: after a lost reply the job may already be started or completed, and a
      // second Start would refuse before the completion below could replay its saved result.
      // #3269: the same read compares the job and its logged passes with what the form showed; any difference stops here.
      let request = unansweredCompletion;
      if (!request) {
        const checkedJob = await completionAcres.prepare(attempt, sprayedOn, startForCompletion);
        request = {
          p_job_id: id!,
          p_applied_info: { ...blankNumbersAsNull(appliedInfo), ...completionAcresInfo(acres, checkedJob, sprayedOn) },
          p_performed_by: profile!.id,
          p_idempotency_key: completeJobIdem.getKeyFor(completeScope),
        };
      }
      sent = request;
      const { data, error } = await supabase.rpc('complete_job', {
        ...request,
        p_idempotency_key: request.p_idempotency_key,
      });
      if (error) throw error;
      const result = assertRpcResult<CompleteJobResult>(data, 'complete_job');
      completeJobIdem.resetKeyFor(completeScope);
      if (stillOnThisJob()) setUnansweredCompletion(null);
      if (profile) logActivity({ event: 'job_completed', description: `Job ${jobNumber} completed → App Record ${result.record_number}`, performedBy: profile.id });
      // Completion committed; the activity log above records it either way. Everything
      // below writes to whatever job is on screen NOW, so it is gated on that still
      // being the job this completion started on.
      if (stillOnThisJob()) {
        toast('success', `Job completed! Application record ${result.record_number} created.`);
        setShowCompleteModal(false);
        setCompleteDraftKept(false);
        setIsDirty(false);
        await fetchJob();
      }
    } catch (err: unknown) {
      // Any replay-binding refusal (another request's or person's key, or a receipt that can never be
      // used) retires the key; nothing ran for THIS request. Safe for a completion even if an earlier
      // attempt committed: the next try runs fresh and the body refuses a record no longer in_progress.
      // Close the modal and reload so a completion an earlier attempt already committed shows.
      const refused = isDefinitiveRpcRejection(err);
      let reload: Promise<unknown> | undefined;
      if (getIdempotencyBindingRejection(err)) {
        completeJobIdem.resetKeyFor(completeScope);
        if (stillOnThisJob()) {
          setShowCompleteModal(false);
          reload = fetchJob();
          setUnansweredCompletion(null);
        }
      } else if (stillOnThisJob()) {
        setUnansweredCompletion(refused ? null : sent);
        reload = showJobAfterRefusal(err, refused && sent !== null, unansweredCompletion !== null);
      }
      reportCompletionFailure(err, attempt, stillOnThisJob(), sent !== null && !refused);
      // The page's buttons stay off until the reload lands, so none of them acts on the job it is about to replace.
      await reload;
    } finally {
      completionInFlight.current = false;
      setCompleting(false);
    }
  };

  const handleCancelJob = async () => {
    const stillOnThisJob = captureRouteEpoch();
    if (status !== 'scheduled' && status !== 'in_progress') {
      toast('error', `Cannot cancel a job in '${status}' status — only scheduled or in-progress jobs can be cancelled`);
      return;
    }
    setCancelling(true);
    try {
      // #1979: through edit_jobs. A job that moved on since loading is skipped, not cancelled.
      const result = await editJobs({
        jobIds: [id!], action: 'cancel', performedBy: profile!.id,
      });
      if (result.cancelled.length === 0) {
        if (stillOnThisJob()) {
          if (result.skipped.some((s) => s.reason === 'deleted')) {
            // #2188: a deleted job reloads read-only; nothing typed there can be saved anyway.
            toast('info', `Job not cancelled: ${summarizeEditJobs(result)}`);
            // Stay locked until the reload lands, so nothing typed meanwhile is overwritten (Luna MED).
            await fetchJob();
            setCancelling(false);
            return;
          }
          // No reload: the form stays editable, so a reload could overwrite what the user types meanwhile.
          toast('info', `Job not cancelled: ${summarizeEditJobs(result)} Refresh to see the job as saved.`);
        }
        setCancelling(false);
        return;
      }
      if (profile) logActivity({ event: 'job_cancelled', description: `Job ${jobNumber} cancelled`, performedBy: profile.id });
      // The cancel committed and is logged. Gate the on-screen half: a stale success
      // toast would claim the job the operator is NOW looking at was cancelled, and the
      // setIsDirty(false) would silently strip that job's unsaved-changes protection.
      if (stillOnThisJob()) {
        toast('success', 'Job cancelled');
        setIsDirty(false);
        await fetchJob();
      }
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'cancel_job' } });
      toast('error', editJobsErrorMessage(err));
    }
    setCancelling(false);
  };

  const handleTransferToInvoice = async () => {
    const stillOnThisJob = captureRouteEpoch();
    setTransferring(true);
    try {
      const idemKey = transferJobIdem.getKey();
      const { data, error } = await supabase.rpc('transfer_job_to_invoice', {
        p_job_id: id!,
        p_performed_by: profile!.id,
        p_idempotency_key: idemKey,
      });
      if (error) throw error;
      assertTransferDataPresent(data);
      const result = assertTransferResultForJob(assertRpcResult<TransferJobResult>(data, 'transfer_job_to_invoice'), id!);
      transferJobIdem.resetKey();
      // The invoice exists either way. Without this gate a stale transfer would clear the
      // dirty flag of whatever job is on screen and then navigate the operator off it.
      if (stillOnThisJob()) {
        setIsDirty(false);
        if (result.split && (result.invoice_count ?? 0) > 1) {
          // U7 multi-owner split: one payable invoice was created per field owner. Navigate to
          // the anchor (primary owner) member; the invoice view links to the sibling invoices.
          toast('success', `Created ${result.invoice_count} split invoices — one per field owner`);
        } else {
          toast('success', `Invoice ${result.invoice_number} created`);
        }
        navigate(`/field-invoices/${result.invoice_id}`);
      }
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'transfer_job_to_invoice' } });
      const resultInvalid = isTransferInvoiceResultInvalid(err);
      const intentRecovery = transferInvoiceErrorMessage(err);
      if (resultInvalid) {
        // A malformed result cannot authorize a blind retry. Keep the transfer
        // control busy until an authoritative job reload settles whether the
        // first attempt produced an invoice. Only that successful reconciliation
        // retires the suspect receipt key and allows a new confirmed attempt.
        // All of it is about THIS job: if the operator has moved to another job,
        // raising this job's reconciliation state or toast would land on that one.
        if (stillOnThisJob()) {
          setTransferReconciliationPending(true);
          toast('error', intentRecovery!);
          if (await fetchJob() && stillOnThisJob()) {
            transferJobIdem.resetKey();
            setTransferReconciliationPending(false);
          }
        }
      } else if (intentRecovery) {
        // The cutover refusal committed nothing and explicitly asks for the same
        // request again, so this is the one immediate same-key retry path.
        toast('error', intentRecovery);
      } else if (hasRpcCode(err, RpcErrorCodes.BLEND_TICKET_ALREADY_BILLED)) {
        // U6 #91b: a blend ticket for this job was already billed — invoicing the job
        // too would double-bill. Point the user at the existing bill instead.
        toast('error', 'A blend ticket for this job has already been billed. Invoicing the job as well would double-charge the customer — void that blend-ticket invoice first if you meant to re-bill here.');
      } else if (hasRpcCode(err, RpcErrorCodes.SPLIT_OVERRIDE_UNSUPPORTED)) {
        // U7: a multi-owner job with per-field $/acre price overrides can't be percentage-split.
        toast('error', 'This job has more than one field owner AND per-field $/acre pricing, which the automatic split does not support. Ask an admin.');
      } else if (hasRpcCode(err, RpcErrorCodes.FIELD_SPLIT_NOT_100)) {
        toast('error', 'One of this job’s fields has ownership splits that don’t add up to 100%. Fix the field billing splits, then transfer again.');
      } else if (hasRpcCode(err, RpcErrorCodes.SPLIT_NO_ACRES)) {
        toast('error', 'This multi-owner job has no billable acres to split. Enter acres to treat on its fields, then transfer again.');
      } else {
        toast('error', sanitizeError(err));
      }
    }
    setTransferring(false);
  };

  /**
   * One load of a recipe or program into the grid. `problem()` is asked after every wait: null = still
   * safe to fill the grid, '' = the user cancelled it, otherwise what changed underneath it.
   */
  const beginChemLoad = (setBusy: (busy: boolean) => void) => {
    const ticket = ++chemLoadTicketRef.current;
    const started = chemLoadBasisRef.current;
    const isCurrent = () => ticket === chemLoadTicketRef.current;
    // An overtaken load can no longer clear its own spinner.
    setLoadingRecipe(false);
    setLoadingProgram(false);
    setBusy(true);
    return {
      problem: (): string | null => {
        const now = chemLoadBasisRef.current;
        if (!isCurrent()) return '';
        if (now.customerId !== started.customerId) return "The job's customer changed while the products were loading. Load them again to price them for this customer.";
        return now.chemRows !== started.chemRows || now.fieldRows !== started.fieldRows
          ? "The job's fields or chemicals changed while the products were loading. Load them again."
          : null;
      },
      end: () => { if (isCurrent()) setBusy(false); },
    };
  };
  /** Starting or completing reloads the job, which would drop products still on their way: they would never be billed. */
  const blockedByChemLoad = (): boolean => {
    if (loadingRecipe || loadingProgram) toast('warning', 'Products are still loading into this job. Wait for them, save, then try again.');
    return loadingRecipe || loadingProgram;
  };
  const cancelChemLoad = () => {
    chemLoadTicketRef.current += 1;
    setLoadingRecipe(false);
    setLoadingProgram(false);
    setShowRecipeModal(false);
    setShowProgramModal(false);
  };

  /**
   * The catalog by id, plus any since-deactivated products in `ids` (allProducts is is_active=true
   * only), so a loaded recipe or program line still gets its cost, price, form and label data. The
   * found ones are kept, so later edits to the line can convert its units too. Throws when the lookup
   * fails: a line without those details must not load as if it were complete.
   */
  const productsIncludingDiscontinued = async (ids: string[], stillWanted: () => boolean): Promise<Map<string, Product>> => {
    const byId = new Map<string, Product>(allProducts.map((p) => [p.id, p] as const));
    const missingIds = [...new Set(ids.filter((pid) => pid && !byId.has(pid)))];
    if (missingIds.length === 0) return byId;
    const { data, error } = await supabase.from('products').select(PRODUCT_COLUMNS).in('id', missingIds);
    if (error) throw error;
    const found = await withAdminCosts('products', (data || []) as unknown as Product[], isAdmin);
    found.forEach((p) => byId.set(p.id, p));
    if (missingIds.some((id) => !byId.has(id))) {
      throw new Error('One of its products is no longer in the catalog, so nothing was loaded. Remove that product from it, then load it again.');
    }
    // A late answer to a dropped load must not replace what a newer one found.
    if (stillWanted()) keepDiscontinuedProducts(found);
    return byId;
  };

  /**
   * Load a recipe's products into the in-memory chem rows (client-side).
   *
   * Unlike the old load_recipe_into_job RPC (which DELETEd all job_chemicals
   * server-side and required a saved job), this maps the recipe items into the
   * editable grid and lets the user choose REPLACE or ADD. It never touches
   * unrelated job data, keeps every line editable, and works on a brand-new
   * unsaved job — the lines persist on the next Save like any other edit. The
   * recipe id is remembered as the per-browser "last used recipe" shortcut.
   */
  const loadRecipeById = async (recipeId: string, mode: 'replace' | 'append') => {
    if (!recipeId) return;
    const tier = requirePricingTier();
    if (tier == null) return;
    const load = beginChemLoad(setLoadingRecipe);
    try {
      const { data, error } = await supabase
        .from('blend_recipe_items')
        .select('*')
        .eq('recipe_id', recipeId)
        .order('sort_order');
      if (error) throw error;
      const items = (data || []) as BlendRecipeItem[];
      const byId = await productsIncludingDiscontinued(items.map((it) => it.product_id), () => load.problem() == null);
      const problem = load.problem() ?? (items.length === 0 ? 'That recipe has no products.' : null);
      if (problem != null) {
        if (problem) toast('error', problem);
        load.end();
        return;
      }

      const acres = sumAcres(fieldRows);
      const exactAcres = sumAcresExact(fieldRows) ?? '0';
      const seeds: ChemRow[] = items.map((item, idx) => {
        const product = byId.get(item.product_id);
        const seed = recipeItemToChemRowSeed(item, product, tier);
        // With fields on the job, re-derive quantity = rate × acres so the loaded
        // line reflects THIS job's acreage. With NO fields yet (acres === 0),
        // keep the recipe's saved quantity instead of zeroing it — it re-derives
        // automatically once fields are added (recomputeChemQtyFromAcres).
        const row = acres > 0
          ? recomputeChemRowForAcres({ ...seed, sort_order: idx }, exactAcres, product?.product_form)
          : { ...seed, sort_order: idx };
        return importedJobChemical(row as ChemRow, product, isAdmin, vendorSourcingOn);
      });

      setChemRows((prev) => {
        const base = mode === 'append' ? prev : [];
        const merged = [...base, ...seeds];
        return merged.map((c, i) => ({ ...c, sort_order: i }));
      });
      setRecipeId(recipeId);
      // Remember as the last-used recipe (per-browser shortcut).
      setLastRecipeId(recipeId);
      setLastRecipeIdState(recipeId);

      const verb = mode === 'append' ? 'Added' : 'Loaded';
      toast('success', `${verb} ${items.length} product${items.length === 1 ? '' : 's'} from recipe — review and Save.`);
      setShowRecipeModal(false);
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'load_recipe_into_job' } });
      if (load.problem() !== '') toast('error', sanitizeError(err));
    }
    load.end();
  };

  const handleLoadRecipe = () => loadRecipeById(selectedRecipeId, recipeMode);

  // P2-4: load a crop program's products into the chem rows. APPENDS (owner
  // decision 2026-07-03) — never wipes existing lines; the user reviews + Saves.
  // Reads the in-memory program (no fetch); mirrors loadRecipeById's seed → acres
  // re-derive so a loaded line reflects THIS job's acreage.
  const loadProgramById = async (programId: string) => {
    if (loadingProgram) return; // in-flight guard: a double-click must not append twice
    const program = cropPrograms.find((p) => p.id === programId);
    if (!program) return;
    if (program.items.length === 0) {
      toast('error', 'That program has no products.');
      return;
    }
    const tier = requirePricingTier();
    if (tier == null) return;
    const load = beginChemLoad(setLoadingProgram);
    try {
    const acres = sumAcres(fieldRows);
    const exactAcres = sumAcresExact(fieldRows) ?? '0';

    const byId = await productsIncludingDiscontinued(program.items.map((it) => it.product_id), () => load.problem() == null);
    const problem = load.problem();
    if (problem != null) {
      if (problem) toast('error', problem);
      return;
    }

    const seeds: ChemRow[] = program.items.map((item, idx) => {
      const product = byId.get(item.product_id);
      const seed = programItemToChemRowSeed(item, product, tier);
      const row = acres > 0
        ? recomputeChemRowForAcres({ ...seed, sort_order: idx }, exactAcres, product?.product_form)
        : { ...seed, sort_order: idx };
      return importedJobChemical(row as ChemRow, product, isAdmin, vendorSourcingOn);
    });
    setChemRows((prev) => [...prev, ...seeds].map((c, i) => ({ ...c, sort_order: i })));
    toast('success', `Added ${program.items.length} product${program.items.length === 1 ? '' : 's'} from "${program.name}" — review and Save.`);
    setShowProgramModal(false);
    setSelectedProgramId('');
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { tags: { source: 'fetch', action: 'load_program_inactive_products' } });
      if (load.problem() !== '') toast('error', sanitizeError(err));
    } finally {
      load.end();
    }
  };

  /** One-click "use last used recipe" — loads the per-browser last recipe (replace). */
  const handleUseLastRecipe = () => {
    if (!lastRecipeId) return;
    if (!recipes.some((r) => r.id === lastRecipeId)) {
      toast('error', 'Your last recipe is no longer available.');
      return;
    }
    loadRecipeById(lastRecipeId, 'replace');
  };

  /** Why these lines cannot go into a recipe, naming the first one, or null. */
  const recipeLinesProblem = (recipeRows: ChemRow[]): string | null => {
    const unchosen = chemRows.find((row, i) => needsTotalChoice(row) && !recipeTotalChoices[i]);
    if (unchosen) return `Choose how "${unchosen.product_name || 'a chemical line'}" is used on the next job: the same total, or its rate per acre.`;
    const acres = sumAcresExact(fieldRows);
    for (const [i, row] of recipeRows.entries()) {
      const hazard = chemBillingHazards.get(i);
      const mismatch = (hazard && hazard.reason !== 'no_acres') || (acres != null && chemQuantityDisagreesWithRate(row, acres) != null);
      const defect = unreadableMoneyDefect(row) ?? recipeItemDefect(row, productFormFor(row.product_id), productFor(row.product_id), acres)
        ?? (mismatch ? 'its total does not match its rate' : null)
        ?? noTierPriceDefect(row, productFor(row.product_id), customerPricingTier, vendorSourcingOn);
      if (defect) return `"${row.product_name || 'A chemical line'}" cannot go in a recipe because ${defect}. Fix the line and save the recipe again.`;
    }
    return null;
  };

  /** Save the current chemical lines as a NEW blend recipe via save_blend_recipe. */
  const handleSaveAsRecipe = async () => {
    if (!profile) return;
    if (!newRecipeName.trim()) { toast('error', 'Recipe name is required'); return; }
    if (blockedByMissingProduct()) return;
    const recipeRows = chemRows.map((row, i) => ({ ...row, recipe_total_only: recipeTotalChoices[i] === 'total' }));
    const problem = recipeLinesProblem(recipeRows);
    if (problem) { toast('error', problem); return; }
    const items = chemRowsToRecipeItems(recipeRows);
    if (items.length === 0) { toast('error', 'Add at least one chemical with a product first.'); return; }
    // One key per name and content, kept until a save is confirmed: a retry after a lost reply returns the saved
    // recipe, also from a reopened dialog, and a changed choice is a new request.
    const recipeName = newRecipeName.trim();
    const saveScope = fingerprintIntentPayload([recipeName, items]);
    const unconfirmed = unconfirmedRecipes.find(recipeName);
    if (unconfirmed && unconfirmed.scope !== saveScope) {
      toast('error', `The last save of "${recipeName}" may have gone through, and this version is different. Give it another name, or put it back as it was and save again.`);
      return;
    }
    setSavingRecipe(true);
    // An unconfirmed save keeps its own key for the whole visit, however long the stored one lasts.
    const idemKey = unconfirmed?.key ?? saveRecipeIdem.getKeyFor(saveScope);
    // Before the request goes out, so a page reloaded while it is on its way still knows the name may be taken.
    if (!unconfirmed) unconfirmedRecipes.remember(recipeName, { scope: saveScope, key: idemKey });
    try {
      const { data, error } = await supabase.rpc('save_blend_recipe', {
        p_recipe_id: null as unknown as string,
        p_name: newRecipeName.trim(),
        p_recipe_type: 'generic',
        p_items: items as unknown as Json,
        p_idempotency_key: idemKey,
      });
      if (error) throw error;
      const result = assertRpcResult<{ recipe_id: string; created: boolean }>(data, 'save_blend_recipe');
      saveRecipeIdem.resetKeyFor(saveScope);
      unconfirmedRecipes.forget(recipeName, idemKey);
      logActivity({ event: 'recipe_created', description: `Recipe "${newRecipeName.trim()}" saved from job ${jobNumber}`, performedBy: profile.id });
      toast('success', `Recipe "${newRecipeName.trim()}" saved`);
      // Refresh the picker so the new recipe is selectable, and mark it last-used.
      await loadLookups();
      setSelectedRecipeId(result.recipe_id);
      setRecipeId(result.recipe_id);
      setLastRecipeId(result.recipe_id);
      setLastRecipeIdState(result.recipe_id);
      setShowSaveRecipeModal(false);
      setNewRecipeName('');
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'save_blend_recipe' } });
      // Anything but a clear refusal may have saved the recipe. A refusal of the contents proves no try did.
      if (isDefinitiveRpcRejection(err) && (!unconfirmed || recipeWasNeverSaved(err))) unconfirmedRecipes.forget(recipeName, idemKey);
      toast('error', sanitizeError(err));
    }
    setSavingRecipe(false);
  };

  // ── Field row handlers ──────────────────────────────────────────────────
  const recomputeChemQtyFromAcres = (rows: FieldRow[]) => {
    const acres = sumAcresExact(rows) ?? '0';
    setChemRows(prev => prev.map(c => recomputeChemRowForAcres(c, acres, productFormFor(c.product_id))));
  };

  /** A field left the job, or left this row: its shares and any read for it go, unless another row still has it. */
  const dropFieldPayers = (fieldId: string, rowsLeft: FieldRow[]) => {
    if (!fieldId || rowsLeft.some((row) => row.field_id === fieldId)) return;
    forgetPayerRead(fieldId);
    forgetSplitToUse(fieldId);
    setShareRows((prev) => prev.filter((s) => s.field_id !== fieldId));
  };

  const addFieldRow = () => {
    setFieldRows([...fieldRows, { field_id: '', field_name: '', acres_to_treat: '', planted_acres: '', crop: '', strip: '', pests: '', sort_order: fieldRows.length }]);
  };
  const addPickerFieldRows = (selections: JobFieldPickerSelection[]) => {
    const existingIds = new Set(fieldRows.map((field) => field.field_id).filter(Boolean));
    const newSelections = selections.filter((selection) => !existingIds.has(selection.field_id));
    if (newSelections.length === 0) {
      setFieldPickerOpen(false);
      return;
    }

    const newRows = newSelections.map((selection, index) => ({
      field_id: selection.field_id,
      field_name: selection.field_name,
      acres_to_treat: selection.billable_acres?.toString() ?? '',
      planted_acres: '',
      crop: selection.crop ?? '',
      strip: '',
      pests: '',
      sort_order: fieldRows.length + index,
    }));
    const updatedRows = [...fieldRows, ...newRows];
    setFieldRows(updatedRows);
    setPickedOwners((known) => ({ ...known,
      ...Object.fromEntries(newSelections.map((selection) => [selection.field_id, { id: selection.customer_id, name: selection.customer_name?.trim() }])) }));
    void readPayers(newSelections.map((selection) => selection.field_id));
    recomputeChemQtyFromAcres(updatedRows);
    setFieldPickerOpen(false);
  };
  const removeFieldRow = (i: number) => {
    const removed = fieldRows[i];
    const updated = fieldRows.filter((_, idx) => idx !== i);
    setFieldRows(updated);
    if (removed) dropFieldPayers(removed.field_id, updated);
    recomputeChemQtyFromAcres(updated);
  };
  const updateFieldRow = (i: number, key: keyof FieldRow, value: string) => {
    const prevFieldId = fieldRows[i].field_id;
    // Picking the field the row already has changes nothing, so its split stays.
    if (key === 'field_id' && value === prevFieldId) return;
    const updated = [...fieldRows];
    updated[i] = { ...updated[i], [key]: value };
    if (key === 'field_id') {
      const f = allFields.find(af => af.id === value);
      updated[i].field_name = f?.field_name || '';
      const defaultAcres = f && billableAcres(f.override_acres, f.measured_acres, f.total_acres);
      if (defaultAcres != null && !updated[i].acres_to_treat) {
        updated[i].acres_to_treat = defaultAcres.toString();
      }
      if (f && f.crop_type && !updated[i].crop) {
        updated[i].crop = f.crop_type;
      }
      // Drop the old field's shares, then read who pays for the new one unless another row already has it.
      dropFieldPayers(prevFieldId, updated);
      if (value && !fieldRows.some((row) => row.field_id === value)) void readPayers([value]);
    }
    setFieldRows(updated);
    if (key === 'acres_to_treat' || key === 'field_id') {
      recomputeChemQtyFromAcres(updated);
    }
  };

  // ── Field route-ordering (field-app parity #5) ──────────────────────────
  // The field order IS the applicator's drive/route order. Reordering only
  // changes the in-memory array order; on Save, fieldsPayload maps each row to
  // sort_order = array index, so the new route order persists via the normal
  // save path. Acreage totals and chemical quantities are order-independent, so
  // a reorder needs no recompute.
  const reorderFieldRows = (from: number, to: number) => {
    if (!canEdit || from === to) return;
    setFieldRows((prev) => moveItem(prev, from, to));
  };
  const moveFieldUp = (i: number) => {
    if (!canEdit || i <= 0) return;
    setFieldRows((prev) => moveUp(prev, i));
  };
  const moveFieldDown = (i: number) => {
    if (!canEdit) return;
    setFieldRows((prev) => (i >= prev.length - 1 ? prev : moveDown(prev, i)));
  };
  const handleFieldDragStart = (i: number) => {
    if (!canEdit) return;
    setDragFieldIndex(i);
  };
  const handleFieldDragOver = (e: React.DragEvent, i: number) => {
    if (!canEdit || dragFieldIndex === null || dragFieldIndex === i) return;
    e.preventDefault(); // allow drop
  };
  const handleFieldDrop = (i: number) => {
    if (!canEdit || dragFieldIndex === null) return;
    reorderFieldRows(dragFieldIndex, i);
    setDragFieldIndex(null);
  };
  const handleFieldDragEnd = () => setDragFieldIndex(null);

  // ── Per-field customer share handlers ───────────────────────────────────
  // Each one ends a running "Use the field's split" for the field, so its reply never replaces what was typed after it.
  const addShareRow = (fieldId: string) => {
    forgetSplitToUse(fieldId);
    setShareRows([...shareRows, { field_id: fieldId, customer_id: '', split_pct: '', is_primary: false }]);
  };
  /** The listed customers, and this row's own payer first: by the name its read gave, which is newer than the list, else by its listed name. */
  const payerOptions = (customerId: string, payerLabel?: string) => {
    const listed = customers.map((c) => ({ value: c.id, name: c.farm_name, account: c.account_number }));
    const own = listed.find((c) => c.value === customerId);
    return boxOptions(listed, { value: customerId, name: payerLabel || own?.name, account: own?.account }, 'Customer (name not loaded)');
  };
  /** Whose a field is, when it is not the job customer's. Crew see just the field's name. */
  const otherOwnerOf = (fieldId: string, listedOwnerId: string | undefined) => {
    const picked = pickedOwners[fieldId];
    // The map's pick speaks only for a field the page's list does not have.
    const ownerId = listedOwnerId ?? picked?.id;
    if (isCrew || !ownerId || !customerId || ownerId === customerId) return null;
    const ownerName = (picked?.id === ownerId && picked?.name?.trim()) || customers.find((c) => c.id === ownerId)?.farm_name?.trim();
    return ownerName ? payerOptions(ownerId, ownerName)[0].label : null;
  };
  /** The job customer's fields, and this row's own field first. Another customer's field shows the office whose it is. */
  const fieldOptions = (row: FieldRow) => {
    const loaded = allFields.find((field) => field.id === row.field_id);
    const name = loaded?.field_name?.trim() || row.field_name.trim() || NO_FIELD_NAME;
    const otherOwner = otherOwnerOf(row.field_id, loaded?.customer_id);
    return boxOptions(customerFields.map((cf) => ({ value: cf.id, name: cf.field_name })),
      { value: row.field_id, name: otherOwner ? `${name} (${otherOwner})` : name }, NO_FIELD_NAME);
  };
  const removeShareRow = (idx: number) => {
    const gone = shareRows[idx];
    forgetSplitToUse(gone.field_id);
    // What is left after a payer is taken off is the office's pick, like a payer picked from the list. A line that never had a percent was none.
    const wasPayer = gone.customer_id && (gone.filled_in || parseFloat(gone.split_pct) > 0);
    setShareRows(shareRows.filter((_, i) => i !== idx)
      .map((share) => (wasPayer && share.field_id === gone.field_id ? { ...share, picked: true } : share)));
  };
  const updateShareRow = (idx: number, key: keyof ShareRow, value: string | boolean) => {
    // Picking the payer the row already has changes nothing.
    if (key === 'customer_id' && value === shareRows[idx].customer_id) return;
    forgetSplitToUse(shareRows[idx].field_id);
    const updated = [...shareRows];
    updated[idx] = { ...updated[idx], [key]: value } as ShareRow;
    if (key === 'customer_id') Object.assign(updated[idx], { payerLabel: customers.find((c) => c.id === value)?.farm_name, picked: true });
    if (key === 'split_pct') updated[idx].picked = true;
    if (key === 'customer_id' || key === 'split_pct') delete updated[idx].owner_filled_in;
    delete updated[idx].filled_in;
    setShareRows(updated);
  };

  // ── Chem row handlers ───────────────────────────────────────────────────
  const addChemRow = () => {
    setChemRows([...chemRows, {
      ...BLANK_PRODUCT_FIELDS, quantity: '0', product_id: '', diluent_rate: '', warehouse: '', sort_order: chemRows.length,
    }]);
  };
  const removeChemRow = (i: number) => setChemRows(chemRows.filter((_, idx) => idx !== i));
  const setChemSupplied = (
    i: number,
    patch: Partial<ChemRow>,
    nextSupplied: boolean,
    returningToCrxStock = false,
  ) => {
    const updated = [...chemRows];
    const row = updated[i];
    if (!row) return;
    // As it bills now: on a batch job the vendor, not the stored tick, decides.
    const wasSupplied = billedChemRows[i]?.customer_supplied ?? row.customer_supplied;
    const next = { ...row, ...patch, customer_supplied: nextSupplied };
    const p = allProducts.find((ap) => ap.id === row.product_id);
    const supplierCost = isAdmin && vendorSourcingOn
      ? supplierCostDraft(row, next, savedChemRowsRef.current, p, productFormFor(row.product_id))
      : undefined;
    if (supplierCost) Object.assign(next, supplierCost);
    if (!nextSupplied && (wasSupplied || returningToCrxStock)) {
      next.price_per_unit_cents = priceWhenBillableAgain(row, productFor(row.product_id), customerPricingTier);
      if (row.product_id && next.price_per_unit_cents !== '' && isBlankOrZeroAmount(row.price_per_unit_cents.trim())) {
        next.price_from_catalog = true;
        toast('info', `${row.product_name || 'The line'} is billed again, at its catalog price.`);
      }
      if (!supplierCost && row.catalog_cost_per_line_unit_dollars == null && !next.cost_from_catalog) {
        Object.assign(next, costWhenBillableAgain(row, p, vendorSourcingOn, { costIsTyped: isAdmin, wasSupplied }));
      }
    }
    updated[i] = next;
    setChemRows(updated);
  };
  /** The lines were priced for the customer being replaced, whose tier may differ. */
  const repriceChemicalsFor = (newCustomerId: string) => {
    const newTier = pricingTierOf(customers.find((c) => c.id === newCustomerId)?.assigned_tier);
    const repriced = repriceForCustomer(chemRows, productFor, newTier);
    setChemRows(repriced.rows);
    const message = newCustomerId ? repriceMessage(repriced) : null;
    if (message) toast('info', message);
  };
  const toggleChemSupplied = (i: number) => {
    if (chemRows[i]) setChemSupplied(i, {}, !chemRows[i].customer_supplied);
  };
  // On a batch job picking the vendor sets customer supplied: "Customer" is $0, any other vendor bills.
  const updateChemSourceVendor = (i: number, vendorId: string | null) => {
    const row = chemRows[i];
    if (!row) return;
    setChemSupplied(i, { source_vendor_id: vendorId },
      customerSuppliedFromSourceVendor(vendorId, sourceVendorOptions) ?? row.customer_supplied,
      row.source_vendor_id !== null && vendorId === null);
  };
  /**
   * A line keeps its product, dose and money when its box is emptied or its own product is picked again: only a
   * blank price is filled. Either would otherwise be a quiet way to swap an agreed price, drop a customer-supplied
   * tick, or guess the unit of a recipe's rate. True when there is nothing more to do.
   */
  const keepsOwnProduct = (i: number, productId: string): boolean => {
    const row = chemRows[i];
    if (!row?.product_id || (productId && productId !== row.product_id)) return false;
    const name = row.product_name || 'That product';
    if (!productId) {
      toast('info', `${name} is still on this line. Pick another product to replace it, or delete the line.`);
    } else if (row.price_per_unit_cents.trim() !== '' || row.price_unreadable !== undefined) {
      toast('info', `${name} is already on this line, so its price and amounts were kept. To start over, delete the line and add it again.`);
    } else {
      const product = productFor(productId);
      const tier = blockedByMissingProduct() ? null : requirePricingTier();
      if (tier == null || !product) return true;
      const price = catalogPriceText(product, row.unit, tier);
      if (price !== '') setChemRows(chemRows.map((c, n) => (n === i ? { ...c, price_per_unit_cents: price, price_from_catalog: true as const } : c)));
      const stockUnit = getStatedTierPriceCents(product, tier) == null ? '' : productStockUnit(product);
      toast('info', price !== '' ? `${name} is now at its catalog price. Its amounts were kept.`
        : `${name} has no catalog price per ${row.unit || 'unit'}. Type a price${stockUnit && stockUnit !== row.unit ? `, or set the Unit to ${stockUnit} and pick it again` : ''}.`);
    }
    return true;
  };
  const updateChemRow = (i: number, key: keyof ChemRow, value: string) => {
    if (key === 'product_id' && keepsOwnProduct(i, value)) return;
    // Picking a product prices it at the customer's tier: never at a guessed one.
    const pickedProduct = key === 'product_id' ? allProducts.find((ap) => ap.id === value) : undefined;
    const pickTier = pickedProduct ? requirePricingTier() : null;
    if (pickedProduct && pickTier == null) return;
    const updated = [...chemRows];
    const acres = sumAcresExact(fieldRows) ?? '0';
    // RELABELLING THE STOCK UNIT MUST NOT KEEP THE OLD UNIT'S MONEY (Codex P1, 2026-08-24).
    // The banner's remedy tells the operator to set the Unit AND re-enter its cost/price —
    // but nothing enforced the second half: changing only `unit` from Lb to Dry oz swapped
    // the label, the units then compared equal, the guard cleared, and the same 150¢
    // figures billed per OUNCE — the 16× overbill wearing the fix as a disguise. The
    // per-unit amounts were entered per the OLD unit, so once the unit's meaning changes
    // they no longer state anything provable: clear them and say so, and the blank-cents
    // save gate holds the row until amounts are re-entered per the new unit. Deliberately
    // NOT auto-converted — 150¢/lb is 9.375¢/oz, which is not whole cents, and silently
    // rounding money is the exact failure class this page exists to refuse.
    // Labelling a BLANK or unrecognised unit is not a relabel — the operator is naming the
    // unit their amounts were always meant in (the blank-unit defect's own remedy), so
    // entered amounts are kept.
    let lineUnitChanged = false;
    if (key === 'unit') {
      const beforeRaw = updated[i]?.unit;
      const beforeNorm = normalizeRateUnit(beforeRaw);
      const afterNorm = normalizeRateUnit(value);
      const sizes = chemUnitSizes(beforeRaw, value, productFormFor(updated[i].product_id));
      lineUnitChanged = (beforeNorm != null || afterNorm != null) && !(sizes && sizes.from === sizes.to);
      const product = productFor(updated[i].product_id);
      const refillsCost = lineUnitChanged && refillsCatalogCost(updated[i], isAdmin, product);
      const carriesMoney = updated[i].catalog_cost_per_line_unit_dollars != null || updated[i].cost_from_catalog
        || unreadableMoneyDefect(updated[i]) != null
        || (parseInt(updated[i].cost_per_unit_cents) || 0) !== 0
        || (parseInt(updated[i].price_per_unit_cents) || 0) !== 0;
      if (carriesMoney && beforeNorm != null && lineUnitChanged) {
        // A non-admin cannot see or enter cost (the server derives it on save), so their line resets
        // cost to 0, not blank, or the blank-cost gate would block a save they cannot fix (CodeRabbit).
        toast('info', unitChangeNotice(updated[i], value, isAdmin, refillsCost));
        updated[i] = { ...updated[i], cost_per_unit_cents: isAdmin ? '' : '0', price_per_unit_cents: '', price_from_catalog: undefined };
      }
      // Also when a blank unit is named: an amount can wait for its unit, text that is not one cannot.
      if (lineUnitChanged) updated[i] = { ...updated[i], ...NO_UNREADABLE_MONEY };
      if (refillsCost) {
        updated[i] = { ...updated[i], cost_from_catalog: true };
        updated[i].cost_per_unit_cents = costAfterUnitEdit(updated[i], value, product, isAdmin);
      }
    }
    if (key === 'rate_unit' || key === 'unit') {
      const before = updated[i];
      updated[i] = applyChemUnitEdit(before, key, value, acres, productFormFor(before.product_id));
      if (key === 'unit' && value && before.driver !== 'rate' && !isBlankOrZeroAmount(before.quantity.trim()) && updated[i].quantity === '') {
        toast('info', `The total of ${before.quantity} ${before.unit} cannot be kept in ${value}, so it was cleared. Type the total in ${value}${decimalsHint(before.quantity)}.`);
      }
      if (key === 'rate_unit' && before.driver !== 'qty' && before.rate_per_acre.trim() !== '' && updated[i].rate_per_acre === '') {
        toast('info', `The Rate Unit changed from ${before.rate_unit} to ${value || 'blank'}, so the rate was cleared. Type the rate per acre in the new unit.`);
      }
    } else {
      const replacesProduct = key === 'product_id' && updated[i].product_id !== '' && updated[i].product_id !== value;
      updated[i] = { ...updated[i], ...(replacesProduct ? BLANK_PRODUCT_FIELDS : {}), ...(isJobMoneyKey(key) ? jobMoneyEdit(key, value) : { [key]: value }) };
    }
    if (key === 'price_per_unit_cents') updated[i].price_from_catalog = undefined;
    if (key === 'cost_per_unit_cents' || lineUnitChanged || key === 'product_id') {
      updated[i].catalog_cost_per_line_unit_dollars = null;
      updated[i].cost_manually_entered = key === 'cost_per_unit_cents';
      updated[i].cost_from_catalog = key === 'unit' && updated[i].cost_from_catalog;
    }
    if (key === 'product_id') {
      const p = allProducts.find(ap => ap.id === value);
      updated[i].product_name = p?.product_name || '';
      if (p) {
        // Auto-fill from the product (criterion #8/#9): warehouse has no product
        // source so it stays whatever the user enters.
        updated[i].vendor = p.vendor || '';
        updated[i].rei_hours = p.rei_hours != null ? p.rei_hours.toString() : '';
        updated[i].phi_days = p.phi_days != null ? p.phi_days.toString() : '';
        // The catalog's rate comes with the unit it is written in, whatever unit the line had, and
        // never replaces a total already typed.
        const keepsTotal = updated[i].driver === 'qty' || (updated[i].driver !== 'rate' && parseFloat(updated[i].quantity) > 0);
        // A catalog rate of 0 is no usual rate: filled in, it would save a line with nothing on it.
        if (Number(p.rate_per_acre) > 0 && !updated[i].rate_per_acre && !keepsTotal) {
          Object.assign(updated[i], { rate_per_acre: String(p.rate_per_acre), rate_unit: p.rate_unit || '', driver: 'rate' });
        }
        // A rate with no unit stays without one, and the line is refused until it is picked: 2 meant as
        // pt/ac but read as fl oz/ac would bill and spray a sixteenth of the dose, and 2 meant as pounds of
        // seed but read as units would bill 2 units an acre.
        const rateHasNoUnit = updated[i].driver === 'rate' && !updated[i].rate_unit.trim() && !isBlankOrZeroAmount(updated[i].rate_per_acre.trim());
        if (!rateHasNoUnit) {
          // Seed and each products are only ever rated in their stock unit; a rate typed in another unit clears.
          if (p.product_form === 'seed' || p.product_form === 'each') updated[i] = applyChemUnitEdit(updated[i], 'rate_unit', p.inventory_unit || '', acres, p.product_form);
          else if (p.rate_unit && !updated[i].rate_unit) updated[i].rate_unit = p.rate_unit;
        }
        // The line is counted, costed and priced in the product's STOCK unit at its exact catalog
        // price (Mason, 2026-12-22), and the rate is converted into it. A total typed before the
        // product was picked is converted, never re-labelled.
        // A missing tier-2/3 price falls back to tier 1 (never a silent $0); a stated $0 is kept.
        // Null when the product states no price at all: the price is then blank and the save asks for
        // one. pickTier is set whenever a product is picked (an unknown tier returned above).
        const tierPriceCents = pickTier == null ? null : getStatedTierPriceCents(p, pickTier);
        updated[i] = applyChemUnitEdit(updated[i], 'unit', productStockUnit(p), acres, asProductForm(p.product_form));
        Object.assign(updated[i], pickedChemicalCost(updated[i], p, quantityTimesDollarsCents(1, p.current_cost ?? 0),
          isAdmin, vendorSourcingOn ? savedChemRowsRef.current : []));
        updated[i].price_per_unit_cents = tierPriceCents?.toString() ?? '';
        updated[i].price_from_catalog = tierPriceCents == null ? undefined : true;
        // Re-derive the quantity now that a rate auto-filled.
        updated[i] = recomputeChemRowForAcres(updated[i], acres, asProductForm(p.product_form));
      }
    }
    const pickNotice = pickedProduct ? productPickNotice(chemRows[i], updated[i]) : null;
    if (pickNotice) toast('info', pickNotice);
    // 3-way calculator (rate ⇄ quantity via total acres).
    updated[i] = applyChemEdit(updated[i], key, value, acres, productFormFor(updated[i].product_id));
    setChemRows(updated);
  };

  // A late load can change the form while "This is Rep A's job" is being answered, so Save runs on what is on screen then.
  const latestHandleSave = useLatestRef(handleSave);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 bg-gray-100 rounded w-48 animate-pulse" />
        <div className="h-64 bg-gray-100 rounded animate-pulse" />
      </div>
    );
  }

  if (costLoadFailed) {
    return (
      <Card>
        <div className="p-6 space-y-3">
          <p className="text-sm text-secondary">This job's chemical costs could not be loaded, so it cannot be edited yet.</p>
          <Button onClick={() => { setLoading(true); void fetchJob(); }}>Retry</Button>
        </div>
      </Card>
    );
  }

  // A failed customers/fields/products read closes editing until a retry succeeds.
  const isDeleted = !isNew && deletedAt !== null;
  // #2188: a deleted job offers nothing that changes it (edit, start, complete, cancel, transfer, print stamps, notices, logs).
  const officeCanChange = isEditable && !isDeleted && !changedElsewhere;
  const takesPreNotice = officeCanChange && !isNew && Boolean(id) && (status === 'scheduled' || status === 'in_progress');
  const canEditUnlessStarting = officeCanChange && (isNew || status === 'scheduled' || status === 'in_progress') && lookupLoadFailures.length === 0 && !lookupsLoading
    // Locked while a new job saves: an edit typed then would be neither saved nor warned about.
    && !(isNew && saving);
  // #3804: locked while Start saves and reloads the job: that reload would wipe an edit typed meanwhile.
  // #4401: the same while Save runs: its reload would silently drop anything typed meanwhile.
  // Also while the notice before spraying is checked and sent: a save or a new status meanwhile would make it an old one.
  const canEdit = canEditUnlessStarting && !starting && !saving && !sendingPreNotice;
  // The other way round: no notice is started or sent while this page still cancels, completes, starts or saves the job.
  const jobChangeUnderWay = cancelling || completing || starting || saving;
  const canChangeService = canChangeJobService(
    { isNew, createdBy: savedApplicationServiceBillingSnapshot?.jobId === id ? savedApplicationServiceBillingSnapshot?.createdBy : null },
    { isAdmin, id: profile?.id },
  );
  // U12: the assigned applicator (job-level applicator_id match — mirrors the
  // existing AppliedRecordsManager canEdit gate a few hundred lines down) can
  // see Start/Complete on THEIR OWN job even though isEditable is office-only.
  // Verified server-side: start_job/complete_job already authorize
  // `is_applicator() AND jobs.applicator_id = actor` (and, after migration
  // 20260706060000, a per-location dispatchee too) — this UI gate was simply
  // narrower than what the RPC already allowed, hiding a legitimate action.
  const isAssignedApplicator = profile?.role === 'applicator' && !!applicatorId && applicatorId === profile?.id;
  // U12 Codex R3 #2: an applicator holding an ACTIVE per-location dispatch row
  // (hasActiveDispatch) can also start/complete — mirrors the assignment-
  // unification migration's server-side authorization. Cancel/Transfer stay
  // office-only (isEditable) — deliberately NOT widened.
  // #68: also allow completing a still-'scheduled' job (sprayed earlier, keyed in
  // now). handleComplete chains start_job → complete_job so the office skips the
  // fake Start-then-Complete click. Start Job also stays available for the
  // start-now-spray-later flow.
  // A batch job closes only through Field work review (complete_job refuses it). The office sees Complete Job only once
  // the job is read as an at-completion job: on a batch job Complete would start the job and then be refused.
  const isBatchJob = jobStockPath.available && jobStockPath.path === 'batch';
  // v0.5.0 apply review 4 (H3): Start never moves a batch job (BATCH_JOB_START_FORBIDDEN for every role); field work does
  // (its first confirmed load, a saved work pass or Job done). Start and Complete show only once the job is read as an
  // at-completion job (the office from the jobs row, crew through get_field_job_work): while that read loads or fails,
  // neither shows, so no one fills the Complete form for a batch job only to have it refused. A scheduled batch job
  // shows where it starts instead.
  const billedFrom = isBatchJob ? 'spray day' : startsAtCompletion ? 'job' : null;
  const jobIsPlanned = isNew || status === 'scheduled';
  const fieldActionAllowedHere = !isNew && !isDeleted && (isEditable || isAssignedApplicator || hasActiveDispatch);
  const canStart = fieldActionAllowedHere && status === 'scheduled' && startsAtCompletion;
  const batchStartHint = fieldActionAllowedHere && status === 'scheduled' && startStockPath.available && startStockPath.path === 'batch';
  const canComplete = !isNew && !isDeleted && startsAtCompletion && (status === 'in_progress' || status === 'scheduled') && (isEditable || isAssignedApplicator || hasActiveDispatch);
  // Cancel/Transfer are OFFICE decisions (cancelling work or converting it to a
  // billable invoice) — not verified-safe to hand an applicator: Cancel had NO
  // role gate at all before U12 (any of admin/sales_rep/applicator viewing this
  // page could click it), and Transfer's only gate was the job's status.
  const canCancel = !isNew && (status === 'scheduled' || status === 'in_progress') && officeCanChange;
  // Batch jobs bill in the field work review's Billing part; the legacy transfer refuses them (BATCH_JOB_BILLING_FORBIDDEN).
  const canTransfer = !isNew && status === 'completed' && officeCanChange && !isBatchJob;
  /** The office can pick who pays for a field of this job that has no payer anywhere. Where nothing was sprayed there is no bill. */
  const canPickPayer = canTransfer && billedFrom === 'job' && !endedUnsprayed;
  const asksWhoPays = (fieldId: string, shares: ShareRow[]) => canPickPayer
    && (shares.length === 0 || (shares.length === 1 && pickedFields.fields.has(fieldId)));
  const completedJobPayerPick = (fieldId: string, shares: ShareRow[], read: unknown) => (id && profile && !read && asksWhoPays(fieldId, shares) ? (
    <CompletedJobPayerPick key={`${id}:${fieldId}:${shares[0]?.customer_id ?? ''}`} jobId={id} fieldId={fieldId} userId={profile.id}
      fieldName={namedFields(fieldRows, (listedId) => listedId === fieldId)[0]} savedId={shares[0]?.customer_id ?? ''}
      options={(customerId) => payerOptions(customerId, customerId === shares[0]?.customer_id ? shares[0].payerLabel : undefined)}
      disabled={transferring || transferReconciliationPending || lookupsLoading || lookupLoadFailures.length > 0}
      ask={(action, attempt) => otherRep.ask(action, attempt)} onUnsaved={notePickUnsaved} captureJob={captureRouteEpoch} onSaved={fetchJob} />
  ) : canPickPayer && !read && shares.length === 1 && pickedFields.failed ? <PickNotRead onRetry={pickedFields.retry} /> : null);

  // Selectable customers for a share row = the field owner + any customer (cross-bill).
  const shareInputCls = 'w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50';

  return (
    <OtherRepWarningContext value={otherRep}>
    <div className="phone-touch space-y-4">
      <UnsavedChangesModal
        open={blocker.state === 'blocked'}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />

      {/* Header */}
      <Breadcrumbs items={[
        { label: 'Jobs', href: '/jobs' },
        { label: isNew ? 'New Job' : (jobNumber || 'Job') },
      ]} />
      <OtherRepNotice warning={otherRep} more={canCancel ? `You can still change it.${canStart || canComplete ? ' Only its rep, its applicator, the office or an admin can start or complete it.' : ''}` : ''} />
      {quoteLinkage && (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-lg text-sm">
          <FileText className="w-4 h-4 text-blue-500 shrink-0" />
          <span className="text-blue-800">Created from Quote{' '}
            <button onClick={() => navigate(`/quotes/${quoteLinkage.quote_id}`)} className="font-semibold underline hover:text-blue-600">{quoteLinkage.quote_number}</button>
            {quoteLinkage.section_name && <> &mdash; {quoteLinkage.section_name}</>}
          </span>
        </div>
      )}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 md:shrink-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-secondary">Spray job</p>
          <h1 className="font-heading text-3xl font-bold leading-tight break-words text-nav-dark md:text-4xl">
            {isNew ? (jobNumber ? `New Job — ${jobNumber}` : 'New Job') : jobNumber}
          </h1>
          {isNew && jobNumber && (
            <p className="text-sm text-secondary mt-1">Next job number (assigned on save)</p>
          )}
          {!isNew && (
            <div className="flex items-center gap-2 mt-1.5">
              {isDeleted
                ? <Badge variant="danger">deleted</Badge>
                : <Badge variant={statusVariant[status]}>{status.replace('_', ' ')}</Badge>}
              <span className="text-sm text-secondary">{parseLocalDate(jobDate).toLocaleDateString()}</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          {!isNew && !isDeleted && ((fieldRows.some((f) => f.field_id) && chemRows.some((c) => c.product_id))
            || status === 'completed' || status === 'invoiced') && (
            <>
              <Button icon={<ClipboardList className="w-4 h-4" />} variant="secondary" onClick={() => setPrintOptionsOpen(true)} loading={generatingSheet !== null}>
                
                Field Sheet
              </Button>
              {fieldRows.some((f) => f.field_id) && chemRows.some((c) => c.product_id) && <Button icon={<MapIcon className="w-4 h-4" />} variant="secondary" onClick={handleMapPagesOnly} loading={generatingSheet !== null}>
                Maps Only
              </Button>}
              <Button icon={<FlaskConical className="w-4 h-4" />} variant="secondary" onClick={handleChemicalReport} loading={generatingChemReport}>
                
                Chem Report
              </Button>
              {fieldRows.some((f) => f.field_id) && chemRows.some((c) => c.product_id) && (
                <>
                  <Button icon={<Truck className="w-4 h-4" />} variant="secondary" onClick={handleLoaderWorksheet} loading={printingLoader}>Loader</Button>
                  {isEditable && <Button icon={<Printer className="w-4 h-4" />} variant="secondary" onClick={handleWpsNotice} loading={printingWps} disabled={jobChangeUnderWay}>WPS Notice</Button>}
                </>
              )}
            </>
          )}
          {canCancel && (
            <Button icon={<Ban className="w-4 h-4" />} variant="danger" onClick={() => otherRep.ask(() => setShowCancelConfirm(true))} loading={cancelling} disabled={sendingPreNotice}>
              
              Cancel Job
            </Button>
          )}
          {batchStartHint && (
            <p className="text-sm text-secondary self-center">Batch job: it starts from field work (its first confirmed load, a saved work pass or Job done).</p>
          )}
          {canStart && (
            <Button icon={<Check className="w-4 h-4" />}
              variant="secondary"
              onClick={() => {
                // U3 (Codex R2 P1): starting refetches the job and resets the dirty
                // baseline — an unsaved Application Service (or any edit) would be
                // silently lost and the later invoice would under-bill. Save first.
                if (isDirty || splitToUseLoading) {
                  toast('warning', 'You have unsaved changes — click Save Changes first, then start the job.');
                  return;
                }
                if (blockedByChemLoad()) return;
                void handleStart();
              }}
              loading={starting}
              disabled={starting || sendingPreNotice || printingWps}
            >
              
              Start Job
            </Button>
          )}
          {canComplete && (
            <Button icon={<Check className="w-4 h-4" />}
              variant="secondary"
              onClick={() => {
                // U3 (Codex P1): completion reads billing-impacting fields (e.g. the
                // Application Service) from the DATABASE — unsaved edits would be
                // silently lost and the invoice would under-bill. Save first.
                if (isDirty || splitToUseLoading) {
                  toast('warning', 'You have unsaved changes — click Save Changes first, then complete the job.');
                  return;
                }
                if (blockedByChemLoad()) return;
                setCompleteDraftKept(Object.values(appliedInfo).some((value) => String(value).trim() !== ''));
                setShowCompleteModal(true);
                if (!unansweredCompletion) void completionAcres.load();
              }}
              // #3804: Start's reload would replace weather and notes typed into the Complete dialog meanwhile.
              // Completing starts a planned job, which can change who the WPS notice being made goes to.
              disabled={starting || sendingPreNotice || printingWps}
            >

              Complete Job
            </Button>
          )}
          {canTransfer && (
            <Button icon={<FileText className="w-4 h-4" />}
              variant="secondary"
              onClick={() => (unsavedPicks.length > 0
                ? toast('warning', `The farm picked for ${namedFields(fieldRows, (fieldId) => unsavedPicks.includes(fieldId)).join(', ')} is not saved. Press Save payer first.`)
                : setShowTransferConfirm(true))}
              loading={transferring}
              disabled={transferReconciliationPending}
            >
              
              Transfer to Invoice
            </Button>
          )}
          {isBatchJob && isEditable && !isDeleted && (status === 'completed' || status === 'invoiced') && (
            <Button icon={<FileText className="w-4 h-4" />} variant="secondary" onClick={() => {
              // Its panel may still be loading: go to the field work now, and on to Billing once it is there.
              (document.getElementById('job-billing') ?? document.getElementById('job-field-work'))?.scrollIntoView({ block: 'start' });
              setGoToBilling((n) => n + 1);
            }}>
              Billing
            </Button>
          )}
          {!isNew && (
            <Button
              variant="secondary"
              icon={<MessageSquarePlus className="w-4 h-4" />}
              showChevron={false}
              onClick={() => setQuickTaskOpen(true)}
            >
              Create Task
            </Button>
          )}
          {(canEdit || (saving && (isNew || canEditUnlessStarting)) || (sendingPreNotice && canEditUnlessStarting)) && (
            <Button icon={<Save className="w-4 h-4" />} onClick={() => otherRep.ask(() => void latestHandleSave.current(false))} loading={saving} disabled={sendingPreNotice}>
              {isNew ? `Save Job ${jobNumber || ''}`.trim() : 'Save Changes'}
            </Button>
          )}
        </div>
      </div>

      {changedElsewhere && <JobChangedBar />}

      {isDeleted && (
        <div role="alert" className="flex items-center gap-2 px-4 py-2.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          <Ban className="w-4 h-4 shrink-0" />
          <span>This job was deleted{deletedAt ? ` on ${new Date(deletedAt).toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE })}` : ''}. It is kept for the record and can no longer be changed.</span>
        </div>
      )}

      {lookupLoadFailures.length > 0 && (
        <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          <span>The {lookupLoadFailures.join(', ')} list could not be loaded, so this job cannot be edited or saved yet.</span>
          <Button size="sm" variant="secondary" onClick={() => { void loadLookups(); }}>Retry</Button>
        </div>
      )}

      {isEditable && (
        <PayersNotReadBar fieldNames={payersNotReadFields} canChange={jobCanStillChange} retryOffered={!saving && !starting && !completing && !cancelling}
          onRetry={() => { void readPayers(fieldRows.map((f) => f.field_id).filter((fieldId) => fieldPayerReads.states.get(fieldId) === 'failed')); }} />
      )}

      {/* §2 Watchdog — inline advisory flags for this job (auto-refreshes on open) */}
      {/* A deleted job has no work left to flag, so its watchdog flags are neither shown nor dismissable (Sol MED). */}
      {!isNew && !isDeleted && id && <WatchdogFlagBanner jobId={id} autoRefresh />}
      {!isNew && !isDeleted && id && <HandMadeBillNote jobId={id} status={status} loads={timesLoaded} />}

      <SectionJumpBar
        sections={[
          { id: 'job-details', label: 'Job' },
          { id: 'job-scheduling', label: 'Scheduling' },
          { id: 'job-fields', label: 'Fields', count: fieldRows.length },
          { id: 'job-chemicals', label: 'Chemicals', count: chemRows.length },
          { id: 'job-loader', label: 'Loader' },
          { id: 'job-applied', label: 'Applied' },
          { id: 'job-map', label: 'Map & logs' },
          { id: 'job-notifications', label: 'Notifications' },
          { id: 'job-notes', label: 'Notes' },
        ]}
      />

      {/* Job Header */}
      <SectionCard id="job-details" icon={<FileText className="w-5 h-5" />} title="Job">
        <div className="p-4 sm:p-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <label className="block text-sm font-medium text-nav-dark mb-1">Customer *</label>
            <select
              value={customerId}
              onChange={(e) => {
                const newCustomerId = e.target.value;
                repriceChemicalsFor(newCustomerId);
                recomputeChemQtyFromAcres([]); // its fields are cleared below
                setCustomerId(newCustomerId);
                setFieldRows([]);
                setShareRows([]);
                restartPayerReads([]);
                restartSplitsToUse([]);
                // New jobs only: prefill the application service from the
                // customer's default. A MANUAL pick is never clobbered, but an
                // AUTO-FILLED one is re-evaluated on every customer change
                // (Codex P2: Customer A's default must not silently ride into
                // Customer B's job and bill the wrong per-acre fee).
                if (isNew && (!applicationServiceId || svcAutoFilledRef.current)) {
                  const selected = customers.find((c) => c.id === newCustomerId);
                  // A switched-off service is hidden for new work, so a default left on one fills nothing in (#2908).
                  const def = selected?.default_application_service?.is_active ? selected.default_application_service_id ?? null : null;
                  changeService(def);
                  svcAutoFilledRef.current = def !== null;
                }
              }}
              disabled={!canEdit}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
            >
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.farm_name}</option>
              ))}
            </select>
            {isCrew && <CrewCustomerContact customer={customers.find((c) => c.id === customerId)} />}
          </div>
          <Input
            label="Job Date *"
            type="date"
            value={jobDate}
            onChange={(e) => setJobDate(e.target.value)}
            disabled={!canEdit}
          />
          <Input
            label="Scheduled Time"
            type="time"
            value={scheduledTime}
            onChange={(e) => setScheduledTime(e.target.value)}
            disabled={!canEdit}
          />
          <div>
            <label className="block text-sm font-medium text-nav-dark mb-1">Applicator</label>
            <select
              value={applicatorId}
              onChange={(e) => setApplicatorId(e.target.value)}
              disabled={!canEdit}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
            >
              <option value="">Select applicator...</option>
              {applicators.map((a) => (
                <option key={a.id} value={a.id}>{a.full_name} ({a.role})</option>
              ))}
            </select>
            {applicatorId && (() => {
              const st = getLicenseStatus(licensesByProfile[applicatorId] || []);
              if (st.status === 'valid') return null;
              return (
                <p className={`mt-1 text-xs font-medium ${
                  st.status === 'expired' ? 'text-red-600' : st.status === 'expiring_soon' ? 'text-yellow-600' : 'text-gray-500'
                }`}>
                  {licenseStatusLabel(st)}
                </p>
              );
            })()}
            {/* U13 (#15-21/#111): saving this dropdown auto-syncs a whole-job
                per-location dispatch via a DB trigger (no click needed). This
                button is for the OTHER case — splitting the job across
                different applicators/crews per location, or reviewing/
                reassigning an existing split. */}
            {/* Codex R4 P2: only render for dispatchable statuses — the wizard's
                RPC rejects anything else with JOB_NOT_DISPATCHABLE at Finish. */}
            {/* #3544: without the Dispatch Board page a rep cannot dispatch from here either. */}
            {!isNew && officeCanChange && (status === 'scheduled' || status === 'in_progress')
              && hasPageAccess(role, profile?.denied_pages ?? [], 'dispatch') && (
              <button
                type="button"
                onClick={openDispatchWizard}
                disabled={dispatchWizardLoading}
                className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-crx-green hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Send className="w-3.5 h-3.5" />
                {dispatchWizardLoading ? 'Loading locations…' : 'Dispatch Locations'}
              </button>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-nav-dark mb-1">Vehicle</label>
            <select
              value={vehicleId}
              onChange={(e) => handleVehicleChange(e.target.value)}
              disabled={!canEdit}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
            >
              <option value="">Select vehicle...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>{v.vehicle_name} ({v.vehicle_type})</option>
              ))}
            </select>
            {canEdit && VEHICLE_CARRIER_DEFAULT_DB_READY && (
              <JobVehicleNotice
                vehicleName={selectedVehicle?.vehicle_name ?? null}
                isSavedVehicle={vehicleId === savedJobVehicleId}
                rateBlank={!carrierRateGpa.trim()}
                offeringRate={rateOffer !== null}
                vehicleRead={vehicleRead}
                serviceRig={serviceRig}
                filling={serviceRigFill !== null}
              />
            )}
          </div>
          {isCrew ? (
            applicationServiceId && (
              <div>
                <p className="text-sm font-medium text-nav-dark mb-1">Application Service</p>
                <p className="text-sm">{savedApplicationServiceName ?? 'Service unavailable'}</p>
              </div>
            )
          ) : (
          <div>
            <label className="block text-sm font-medium text-nav-dark mb-1">Application Service</label>
            <ApplicationServicePicker
              value={applicationServiceId}
              savedName={applicationServiceId === savedServiceId ? savedApplicationServiceName : null}
              onChange={(v) => {
                // Any change through the picker is the user's hand — from here
                // on, customer switches must not overwrite it (Codex P2).
                svcAutoFilledRef.current = false;
                changeService(v);
              }}
              disabled={!canEdit || !canChangeService}
            />
            {!canChangeService && <p className="mt-1 text-xs text-secondary">{JOB_SERVICE_OWNER_ONLY_MESSAGE}</p>}
            <ApplicationServiceBillingSummary
              isOffice={!isCrew}
              billing={applicationServiceBilling}
              loadFailed={applicationServiceBillingLoadFailed}
            />
            {!APPLICATION_SERVICE_BILLING_DB_READY && (
              <p className="mt-1 text-xs text-gray-500">Adds a per-acre machine fee to this job's invoice.</p>
            )}
          </div>
          )}
          <Input
            label="Batch ID"
            value={batchId}
            onChange={(e) => setBatchId(e.target.value)}
            placeholder="Group related jobs"
            disabled={!canEdit}
          />
        </div>
        </div>
      </SectionCard>

      {/* ─────────────── LOCATIONS ─────────────── */}
          {/* Scheduling fields */}
          <SectionCard id="job-scheduling" icon={<CalendarClock className="w-5 h-5" />} title="Scheduling">
            <div className="p-4 sm:p-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Input label="Call Date" type="date" value={callDate} onChange={(e) => setCallDate(e.target.value)} disabled={!canEdit} />
              <Input label="Date Proposed" type="date" value={dateProposed} onChange={(e) => setDateProposed(e.target.value)} disabled={!canEdit} />
              <Input label="Time Proposed" type="time" value={timeProposed} onChange={(e) => setTimeProposed(e.target.value)} disabled={!canEdit} />
              <Input label="Schedule Date" type="date" value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)} disabled={!canEdit} />
              <Input label="Date Expires" type="date" value={dateExpires} onChange={(e) => setDateExpires(e.target.value)} disabled={!canEdit} />
              <div>
                <label className="block text-sm font-medium text-nav-dark mb-1">Consultant</label>
                <select
                  value={consultantId}
                  onChange={(e) => setConsultantId(e.target.value)}
                  disabled={!canEdit}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
                >
                  <option value="">Select consultant...</option>
                  {applicators.map((a) => (
                    <option key={a.id} value={a.id}>{a.full_name} ({a.role})</option>
                  ))}
                </select>
              </div>
              {/* Field-app parity #6: ground crew — a filterable job attribute. */}
              <div>
                <label className="block text-sm font-medium text-nav-dark mb-1">Ground Crew</label>
                <select
                  value={groundCrewId}
                  onChange={(e) => setGroundCrewId(e.target.value)}
                  disabled={!canEdit}
                  aria-label="Ground crew"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
                >
                  <option value="">No crew</option>
                  {groundCrews.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            </div>
            </div>
          </SectionCard>

          {/* Fields + per-field agronomy + customer shares */}
          <SectionCard
            id="job-fields"
            icon={<MapPin className="w-5 h-5" />}
            title={`Fields (${fieldRows.length})`}
            action={canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button icon={<MapPin className="w-4 h-4" />}
                    size="sm"
                    variant="secondary"
                    onClick={() => setFieldPickerOpen(true)}
                    disabled={!fieldsLookupReady}
                    title={!fieldsLookupReady ? 'Loading fields…' : undefined}
                  >
                    Select locations on map
                  </Button>
                  <Button icon={<Plus className="w-4 h-4" />}
                    size="sm"
                    variant="secondary"
                    onClick={addFieldRow}
                    disabled={!customerId || !fieldsLookupReady}
                    title={!fieldsLookupReady ? 'Loading fields…' : undefined}
                  >
                    Add Field
                  </Button>
                </div>
              )}
          >
            <div className="p-4 sm:p-5">
            {fieldRows.length > 1 && (
              <p className="text-xs text-secondary mb-4 flex items-center gap-1">
                <GripVertical className="w-3.5 h-3.5 text-gray-400" />
                Drag the handle (or use the up/down arrows) to set the applicator&rsquo;s drive order. Stop&nbsp;1 is visited first.
              </p>
            )}
            {fieldRows.length === 0 ? (
              <p className="text-sm text-secondary text-center py-4">
                {customerId ? 'No fields added. Click "Add Field" to assign fields.' : 'Select a customer first.'}
              </p>
            ) : (
              <div className="space-y-4">
                {fieldRows.map((f, i) => {
                  const fieldShares = shareRows
                    .map((s, idx) => ({ ...s, idx }))
                    .filter((s) => f.field_id && s.field_id === f.field_id);
                  const payerRead = fieldPayerReads.states.get(f.field_id);
                  const isDragging = dragFieldIndex === i;
                  const isDropTarget = dragFieldIndex !== null && dragFieldIndex !== i;
                  return (
                    <div
                      key={i}
                      onDragOver={(e) => handleFieldDragOver(e, i)}
                      onDrop={() => handleFieldDrop(i)}
                      className={`flex gap-2 border rounded-lg p-3 transition-colors ${
                        isDragging ? 'border-crx-green bg-crx-green/5 opacity-60' : 'border-gray-200'
                      } ${isDropTarget ? 'border-dashed border-crx-green/60' : ''}`}
                    >
                      {/* Route-order rail (field-app parity #5): drag handle, stop
                          number, and keyboard/touch up-down fallback. */}
                      <div className="flex flex-col items-center gap-1 pt-5 shrink-0">
                        <span
                          draggable={canEdit && fieldRows.length > 1}
                          onDragStart={() => handleFieldDragStart(i)}
                          onDragEnd={handleFieldDragEnd}
                          className={`${canEdit && fieldRows.length > 1 ? 'cursor-grab active:cursor-grabbing text-gray-400 hover:text-crx-green' : 'text-gray-300'}`}
                          title={canEdit && fieldRows.length > 1 ? 'Drag to set route order' : undefined}
                          aria-hidden="true"
                        >
                          <GripVertical className="w-4 h-4" />
                        </span>
                        <span
                          className="text-xs font-semibold text-secondary tabular-nums"
                          title={`Route stop ${i + 1} of ${fieldRows.length}`}
                        >
                          {i + 1}
                        </span>
                        {canEdit && fieldRows.length > 1 && (
                          <div className="flex flex-col">
                            <button
                              type="button"
                              onClick={() => moveFieldUp(i)}
                              disabled={i === 0}
                              className="text-gray-400 enabled:hover:text-crx-green disabled:opacity-30 disabled:cursor-not-allowed"
                              title="Move earlier in route"
                              aria-label={`Move ${f.field_name || `field ${i + 1}`} earlier in the route`}
                            >
                              <ChevronUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveFieldDown(i)}
                              disabled={i === fieldRows.length - 1}
                              className="text-gray-400 enabled:hover:text-crx-green disabled:opacity-30 disabled:cursor-not-allowed"
                              title="Move later in route"
                              aria-label={`Move ${f.field_name || `field ${i + 1}`} later in the route`}
                            >
                              <ChevronDown className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Field content (selection + agronomy + shares) */}
                      <div className="flex-1 min-w-0 space-y-3">
                      {/* Field selection + agronomy grid */}
                      <div className="grid grid-cols-2 md:grid-cols-7 gap-2 items-end">
                        <div className="col-span-2 md:col-span-2">
                          <label className="block text-xs font-medium text-secondary mb-1">Field</label>
                          <SearchableSelect
                            options={fieldOptions(f)}
                            value={f.field_id}
                            onChange={(value) => updateFieldRow(i, 'field_id', value)}
                            disabled={!canEdit}
                            placeholder="Select field..."
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-secondary mb-1">Acres</label>
                          <input type="number" value={f.acres_to_treat} onChange={(e) => updateFieldRow(i, 'acres_to_treat', e.target.value)}
                            disabled={!canEdit} min={0} className={shareInputCls} />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-secondary mb-1">Planted ac</label>
                          <input type="number" value={f.planted_acres} onChange={(e) => updateFieldRow(i, 'planted_acres', e.target.value)}
                            disabled={!canEdit} min={0} className={shareInputCls} />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-secondary mb-1">Crop</label>
                          <input type="text" value={f.crop} onChange={(e) => updateFieldRow(i, 'crop', e.target.value)}
                            disabled={!canEdit} className={shareInputCls} />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-secondary mb-1">Strip</label>
                          <input type="text" value={f.strip} onChange={(e) => updateFieldRow(i, 'strip', e.target.value)}
                            disabled={!canEdit} placeholder="N/Y" className={shareInputCls} />
                        </div>
                        <div className="flex items-end gap-1">
                          <div className="flex-1">
                            <label className="block text-xs font-medium text-secondary mb-1">Pests</label>
                            <input type="text" value={f.pests} onChange={(e) => updateFieldRow(i, 'pests', e.target.value)}
                              disabled={!canEdit} className={shareInputCls} />
                          </div>
                          {canEdit && (
                            <button onClick={() => removeFieldRow(i)} className="text-red-500 hover:text-red-700 p-1.5" title="Remove field">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Per-field customer shares */}
                      {f.field_id && (
                        <div className="bg-gray-50 rounded-lg p-2.5">
                          <FieldSharesHeader fieldName={namedFields(fieldRows, (fieldId) => fieldId === f.field_id)[0]} shares={fieldShares}
                            read={payerRead} crew={isCrew} canChange={jobCanStillChange} planned={jobIsPlanned} completed={status === 'completed'} endedUnsprayed={endedUnsprayed}
                            billedFrom={billedFrom} asksWhoPays={asksWhoPays(f.field_id, fieldShares)} />
                          <FieldSetupDiffers setup={payerRead ? undefined : fieldSetupSplits.get(f.field_id)} shares={fieldShares}
                            completed={status === 'completed'} pickOffered={asksWhoPays(f.field_id, fieldShares)} disabled={!canEdit || completing || cancelling}
                            read={splitToUseReads.states.get(f.field_id)} onUse={() => { void readSplitToUse([f.field_id]); }} />
                          <div className="space-y-1.5">
                            {fieldShares.map((s) => (
                              <div key={s.idx} className="flex items-center gap-2">
                                {isCrew ? (
                                  <span className="text-sm">{s.payerLabel ?? 'Customer'}</span>
                                ) : (
                                  <SearchableSelect
                                    options={payerOptions(s.customer_id, s.payerLabel)}
                                    value={s.customer_id}
                                    onChange={(value) => updateShareRow(s.idx, 'customer_id', value)}
                                    disabled={!canEdit}
                                    placeholder="Select customer..."
                                  />
                                )}
                                {!isCrew && (
                                  <input
                                    type="number" min={0} max={100} step="0.01"
                                    value={s.split_pct}
                                    onChange={(e) => updateShareRow(s.idx, 'split_pct', e.target.value)}
                                    disabled={!canEdit} placeholder="%"
                                    className="w-20 px-2 py-1 text-sm border border-gray-200 rounded text-right disabled:bg-gray-50"
                                  />
                                )}
                                <label className="flex items-center gap-1 text-xs text-secondary whitespace-nowrap">
                                  <input type="checkbox" checked={s.is_primary} disabled={!canEdit}
                                    onChange={(e) => updateShareRow(s.idx, 'is_primary', e.target.checked)} />
                                  Primary
                                </label>
                                {canEdit && (
                                  <button onClick={() => removeShareRow(s.idx)} className="text-red-500 hover:text-red-700 p-1" title="Remove share">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                          {completedJobPayerPick(f.field_id, fieldShares, payerRead)}
                          {canEdit && !payerRead && (
                            <button onClick={() => addShareRow(f.field_id)} className="mt-1.5 text-xs font-medium text-crx-green hover:underline inline-flex items-center gap-0.5">
                              <Plus className="w-3 h-3" /> Add customer share
                            </button>
                          )}
                        </div>
                      )}
                      </div>
                    </div>
                  );
                })}
                <p className="text-xs text-secondary text-right">Total: {totalAcres.toLocaleString()} acres</p>
              </div>
            )}
            </div>
          </SectionCard>

      {fieldPickerOpen && (
        <Suspense fallback={null}>
          <JobFieldPickerModal
            open={fieldPickerOpen}
            onClose={() => setFieldPickerOpen(false)}
            onAdd={addPickerFieldRows}
            alreadyOnJobIds={new Set(fieldRows.map((field) => field.field_id).filter(Boolean))}
            billableAcresById={jobPickerBillableAcresById}
          />
        </Suspense>
      )}

      {/* ─────────────── CHEMICALS / CHARGES ─────────────── */}
        <SectionCard
          id="job-chemicals"
          icon={<Beaker className="w-5 h-5" />}
          title={`${isCrew ? 'Chemicals' : 'Chemicals / Charges'} (${chemRows.length})`}
          action={canEdit && (
            <div className="flex gap-2 flex-wrap">
              {canEdit && (
                <Button icon={<Beaker className="w-4 h-4" />} size="sm" variant="secondary" disabled={loadingRecipe || loadingProgram} onClick={() => { setSelectedRecipeId(''); setRecipeMode('replace'); setShowRecipeModal(true); }}>
                  Select Recipe
                </Button>
              )}
              {canEdit && cropPrograms.some((p) => p.is_active) && (
                <Button icon={<Sprout className="w-4 h-4" />} size="sm" variant="secondary" disabled={loadingRecipe || loadingProgram} onClick={() => { setSelectedProgramId(''); setShowProgramModal(true); }}
                  title="Add a saved crop program's products to this job">
                  Load Program
                </Button>
              )}
              {canEdit && lastRecipeId && recipes.some((r) => r.id === lastRecipeId) && (
                <Button icon={<History className="w-4 h-4" />} size="sm" variant="secondary" onClick={handleUseLastRecipe} loading={loadingRecipe}
                  title={`Load "${recipes.find((r) => r.id === lastRecipeId)?.name || 'last recipe'}" (replaces current chemicals)`}>
                  Use Last Recipe
                </Button>
              )}
              {canEdit && loadingRecipe && !showRecipeModal && (
                <Button size="sm" variant="secondary" onClick={cancelChemLoad}>Cancel Loading</Button>
              )}
              {canEdit && (
                <Button icon={<BookmarkPlus className="w-4 h-4" />} size="sm" variant="secondary"
                  disabled={chemRowsToRecipeItems(chemRows).length === 0 || loadingRecipe || loadingProgram}
                  onClick={() => {
                    setNewRecipeName('');
                    setRecipeTotalChoices({});
                    setShowSaveRecipeModal(true);
                  }}
                  title="Save the current chemical lines as a reusable recipe">
                  Save as Recipe
                </Button>
              )}
              {canEdit && (
                <Button icon={<Plus className="w-4 h-4" />} size="sm" variant="secondary" onClick={addChemRow}>
                  Add Chemical
                </Button>
              )}
            </div>
          )}
        >
          <div className="p-4 sm:p-5">
          <JobLabelCorrectionsNotice
            rows={chemRows}
            canEdit={canEdit && !isNew}
            onApply={setChemRows}
            dismissedSignature={labelDismissal}
            onDismiss={setLabelDismissal}
          />
          {chemRows.length === 0 ? (
            <p className="text-sm text-secondary text-center py-4">No chemicals added.</p>
          ) : (
            <div className="space-y-3">
              {chemRows.map((c, i) => {
                const totalApplied = parseFloat(c.quantity) || 0;
                // FIX 1 (Wave 2b): pass the product's form so this in-page gal/lb
                // preview matches the server convert_to_gl_lb (and the #11 report at
                // ~813-926 / FieldAppChemicalEntry). Without it a LIQUID line measured
                // in bare 'oz' takes the legacy branch and is mis-classified as POUNDS
                // (oz = 1/16 lb) instead of FLUID ounces (1/128 gal) — the preview then
                // disagrees with the saved/invoiced value.
                // Inactive-safe (Codex P2, 2026-08-23): a discontinued product read straight
                // out of allProducts has no form, which silently takes the liquid branch.
                const previewForm = productFormFor(c.product_id);
                const previewStockUnit = productFor(c.product_id)?.inventory_unit;
                const conv = toGallonOrLbEquivalent(totalApplied, c.unit, previewForm);
                const hazard = chemBillingHazards.get(i);
                const rowDefect = chemRowDefects.get(i);
                return (
                  <div key={i} className={`border rounded-lg p-3 space-y-2 ${hazard || rowDefect ? 'border-red-400 bg-red-50' : 'border-gray-200'}`}>
                    <ChemicalLineWarnings rowDefect={rowDefect} hazard={hazard} isCrew={isCrew} rateUnit={c.rate_unit} unit={c.unit} totalApplied={totalApplied} />
                    <ChemicalPriceNotices isAdmin={isAdmin} isCrew={isCrew} status={status} row={billedChemRows[i]} product={productFor(c.product_id)} form={previewForm} tier={customerPricingTier} />
                    <OwnerSplitNotice editable={canEditUnlessStarting} rowDefect={rowDefect} row={billedChemRows[i]} stockUnit={previewStockUnit} form={previewForm} ownerAcres={ownerAcres} />
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-12 md:col-span-3">
                        <label className="block text-xs font-medium text-secondary mb-1">Chemical</label>
                        <JobChemicalProductPicker
                          products={allProducts}
                          current={productFor(c.product_id)}
                          savedName={c.product_name}
                          value={c.product_id}
                          onChange={(value) => updateChemRow(i, 'product_id', value)}
                          disabled={!canEdit}
                        />
                      </div>
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">Warehouse</label>
                        <input type="text" value={c.warehouse} onChange={(e) => updateChemRow(i, 'warehouse', e.target.value)}
                          disabled={!canEdit} placeholder="Warehouse" className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">Vendor</label>
                        <input type="text" value={c.vendor} onChange={(e) => updateChemRow(i, 'vendor', e.target.value)}
                          disabled={!canEdit} placeholder="Vendor" className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      <div className="col-span-4 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">Rate/ac</label>
                        <input type="number" value={c.rate_per_acre} onChange={(e) => updateChemRow(i, 'rate_per_acre', e.target.value)}
                          disabled={!canEdit} step="0.0001" className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      <div className="col-span-4 md:col-span-2">
                        {/* The per-acre RATE unit (e.g. pt/ac) — this is what the job
                            list summary and the WPS notice read from rate_unit. */}
                        <label className="block text-xs font-medium text-secondary mb-1">Rate Unit</label>
                        <select value={c.rate_unit} onChange={(e) => updateChemRow(i, 'rate_unit', e.target.value)}
                          disabled={!canEdit} className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50">
                          <option value="" disabled={previewForm === 'seed' || previewForm === 'each'}>-- unit --</option>
                          {/* WaveB: canonical bare units filtered by product form (Codex P2); grandfather a legacy/mismatched value */}
                          {c.rate_unit && !rateUnitOptionsForProduct(unitConversions, previewForm, previewStockUnit).some((uc) => uc.unit === c.rate_unit) && (
                            <option value={c.rate_unit}>{c.rate_unit} (existing)</option>
                          )}
                          {rateUnitOptionsForProduct(unitConversions, previewForm, previewStockUnit).map((uc) => (
                            <option key={uc.id} value={uc.unit}>{uc.unit}</option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-4 md:col-span-1 flex items-end">
                        {canEdit && (
                          <button onClick={() => removeChemRow(i)} className="text-red-500 hover:text-red-700 p-1.5" title="Remove chemical">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">{totalAppliedLabel}</label>
                        <input type="number" value={c.quantity} onChange={(e) => updateChemRow(i, 'quantity', e.target.value)}
                          disabled={!canEdit} step="0.0001" min="0" className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                        <SprayedLineAmount amounts={sprayedAmounts} quantity={c.quantity} unit={c.unit} />
                      </div>
                      <div className="col-span-6 md:col-span-1">
                        {/* Measure unit of the total applied (e.g. GAL / LB) — drives the
                            gallon/lb conversion and the loader-worksheet total. */}
                        <label className="block text-xs font-medium text-secondary mb-1">Unit</label>
                        <select value={c.unit} onChange={(e) => updateChemRow(i, 'unit', e.target.value)}
                          disabled={!canEdit} className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50">
                          <option value="" disabled={previewForm === 'seed' || previewForm === 'each'}>-- unit --</option>
                          {/* WaveB: canonical bare units filtered by product form (Codex P2); grandfather a legacy/mismatched value */}
                          {c.unit && !rateUnitOptionsForProduct(unitConversions, previewForm, previewStockUnit).some((uc) => uc.unit === c.unit) && (
                            <option value={c.unit}>{c.unit} (existing)</option>
                          )}
                          {rateUnitOptionsForProduct(unitConversions, previewForm, previewStockUnit).map((uc) => (
                            <option key={uc.id} value={uc.unit}>{uc.unit}</option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-6 md:col-span-1">
                        <label className="block text-xs font-medium text-secondary mb-1">Equiv.</label>
                        <div className="px-2 py-1.5 text-sm bg-gray-50 border border-gray-100 rounded-lg text-secondary">
                          {conv ? `${conv.value.toLocaleString()} ${conv.unit}` : '—'}
                        </div>
                      </div>
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">Diluent Rate</label>
                        <input type="number" value={c.diluent_rate} onChange={(e) => updateChemRow(i, 'diluent_rate', e.target.value)}
                          disabled={!canEdit} step="0.01" className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">REI (hrs)</label>
                        <input type="number" value={c.rei_hours} onChange={(e) => updateChemRow(i, 'rei_hours', e.target.value)}
                          disabled={!canEdit} className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      <div className="col-span-6 md:col-span-2">
                        <label className="block text-xs font-medium text-secondary mb-1">PHI (days)</label>
                        <input type="number" value={c.phi_days} onChange={(e) => updateChemRow(i, 'phi_days', e.target.value)}
                          disabled={!canEdit} className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50" />
                      </div>
                      {isAdmin && (
                      <div className="col-span-6 md:col-span-2">
                        {/* An admin can override either a saved catalog rate or a new catalog estimate. */}
                        <JobChemicalPriceBox id={`job-chem-cost-${i}`} label="Cost" unit={c.unit} centsText={c.cost_per_unit_cents} unreadable={c.cost_unreadable}
                          placeholder={jobCostPlaceholder(c)} disabled={moneyLocked(c, canEdit)} onType={(text) => updateChemRow(i, 'cost_per_unit_cents', text)} />
                        {showsSavedCatalogCost(c) && (
                          <p className="text-xs text-secondary">The total uses the full catalog rate. Type a cost to override it.</p>
                        )}
                      </div>
                      )}
                      {!isCrew && (
                      <div className="col-span-6 md:col-span-2">
                        <JobChemicalPriceBox id={`job-chem-price-${i}`} label="Price" hint={estimateHint(c, status)} unit={c.unit} centsText={c.price_per_unit_cents} unreadable={c.price_unreadable}
                          placeholder={jobPricePlaceholder(c)} disabled={moneyLocked(c, canEdit)} onType={(text) => updateChemRow(i, 'price_per_unit_cents', text)} />
                      </div>
                      )}
                    </div>
                    {!isCrew && (
                      <SourcedFromControl
                        isOffice={!isCrew}
                        stockPath={jobStockPath}
                        available={chemicalSourceDataAvailable && sourceVendorsAvailable}
                        canEdit={canEdit}
                        sourceVendorId={c.source_vendor_id ?? null}
                        vendors={sourceVendorOptions}
                        savedSourceVendorIds={savedSourceVendorIds}
                        resolvedSavedSourceVendorIds={savedSourceVendors.map((vendor) => vendor.id)}
                        vendorListLoadFailed={sourceVendorsLoadFailed}
                        onChange={(vendorId) => updateChemSourceVendor(i, vendorId)}
                      />
                    )}
                    {/* #53/#54: grower-supplied product — applied but not deducted or billed. */}
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="checkbox"
                        id={`cust-supp-${i}`}
                        checked={billedChemRows[i].customer_supplied}
                        onChange={() => toggleChemSupplied(i)}
                        disabled={!canEdit || legacySupplyLocked}
                        className="h-4 w-4 rounded border-gray-300 text-crx-green focus:ring-crx-green disabled:opacity-50"
                      />
                      <label htmlFor={`cust-supp-${i}`} className="text-xs font-medium text-secondary select-none">
                        {customerSuppliedLabel(isCrew, vendorSourcingOn)}
                      </label>
                    </div>
                    {/* §5 Label-Rate Guardrails: rate-vs-max + PHI-vs-harvest on the job mix
                        grid (unit-safe; never blocks here — the save gate handles block mode).
                        Label max is read live from allProducts so it works on reopen too. */}
                    {(() => {
                      if (!c.product_id) return null;
                      const cmp = chemRateComparisons[i];
                      const phi = phiHarvestWarning(parseFloat(c.phi_days) || null, jobEarliestHarvestDate, harvestWaitFrom);
                      if (cmp.status === 'no_rate' && phi.status !== 'inside_window') return null;
                      return (
                        <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
                          {cmp.status === 'over' && (
                            <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${guardrailMode === 'block' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
                              <ShieldAlert className="w-3 h-3" /> {guardrailMode === 'block' ? 'Over label rate — override required' : 'Over label rate'} ({overLabelRateText(cmp, chemLabelLines[i])})
                            </span>
                          )}
                          {cmp.status === 'no_label_max' && (
                            <span className="inline-flex items-center gap-1 rounded bg-gray-100 px-2 py-0.5 text-gray-500">
                              <AlertTriangle className="w-3 h-3" /> No label max on file
                            </span>
                          )}
                          {cmp.status === 'cannot_compare' && (
                            <span className="inline-flex items-center gap-1 rounded bg-gray-100 px-2 py-0.5 text-gray-500">
                              <AlertTriangle className="w-3 h-3" /> Units differ — rate not checked
                            </span>
                          )}
                          {phi.status === 'inside_window' && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 font-medium text-amber-800">
                              <CalendarClock className="w-3 h-3" /> Harvest {phi.harvestDate} is inside the {phi.phiDays}-day PHI window (earliest {phi.earliestHarvest})
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
              <JobAmountTotals amounts={sprayedAmounts} rows={billedChemRows} planned={{ totalCostCents, totalPriceCents }}
                isAdmin={isAdmin} isCrew={isCrew} costCalculatedOnSave={costCalculatedOnSave} />
            </div>
          )}
          </div>
        </SectionCard>

      {/* ─────────────── LOADER WORKSHEET ─────────────── */}
        <SectionCard id="job-loader" icon={<Truck className="w-5 h-5" />} title="Loader Worksheet">
          <div className="p-4 sm:p-5">
          {isNew ? (
            <>
          {/* Inputs: carrier rate (gal/acre) drives spray volume; tank capacity is
              the per-job override (blank = use the assigned vehicle's capacity). */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div>
              <label className="block text-sm font-medium text-nav-dark mb-1">
                Carrier Rate (gal/acre)
                <RigCarrierSourceHint
                  isOffice={!isCrew}
                  label={!isCrew ? carrierRateSourceLabel(carrierRateGpa, carrierRateOrigin) : null}
                />
              </label>
              <input
                type="number"
                value={carrierRateGpa}
                onChange={(e) => handleCarrierRateEdit(e.target.value)}
                disabled={!canEdit}
                step="0.1"
                min="0"
                placeholder="e.g. 15"
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
              />
              <p className="mt-1 text-xs text-secondary">Spray volume = total acres × carrier rate.</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-nav-dark mb-1">Vessel being loaded</label>
              <select
                value={loaderVesselId}
                onChange={(e) => {
                  const selectedVesselId = e.target.value;
                  setLoaderVesselId(selectedVesselId);
                  setTankCapacity(capacityForLoaderVesselSelection(selectedVesselId, loaderVesselOptions));
                }}
                disabled={!canEdit}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
              >
                {loaderVesselOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <label className="block text-sm font-medium text-nav-dark mt-3 mb-1">Tank Capacity (gal)</label>
              <input
                type="number"
                value={tankCapacity}
                onChange={(e) => setTankCapacity(e.target.value)}
                disabled={!canEdit}
                step="1"
                min="0"
                placeholder={assignedVehicleCapacity ? `Vehicle: ${assignedVehicleCapacity}` : 'Enter capacity'}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50"
              />
              <p className="mt-1 text-xs text-secondary">
                {tankCapacity.trim() !== ''
                  ? 'Per-job override.'
                  : assignedVehicleCapacity
                    ? `Using the ${savedVehicleName || 'vehicle'} capacity (${assignedVehicleCapacity} ${assignedVehicleCapacityUnit || 'gal'}).`
                    : 'No vehicle capacity — enter one to plan loads.'}
              </p>
            </div>
          </div>

          {loaderWorksheet.valid ? (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-2xl font-bold text-nav-dark">{loaderWorksheet.spray_volume.toLocaleString()}</p>
                  <p className="text-xs text-secondary">Spray Volume (gal)</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-2xl font-bold text-nav-dark">{loaderWorksheet.tank_capacity.toLocaleString()}</p>
                  <p className="text-xs text-secondary">Tank Capacity (gal)</p>
                </div>
                <div className="bg-crx-green-tint rounded-lg p-3">
                  <p className="text-2xl font-bold text-crx-green">{loaderWorksheet.loads_count}</p>
                  <p className="text-xs text-secondary">Loads Needed</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <p className="text-2xl font-bold text-nav-dark">
                    {loaderWorksheet.partial_load_volume > 0 ? `${loaderWorksheet.partial_load_volume.toLocaleString()}` : 'None'}
                  </p>
                  <p className="text-xs text-secondary">Partial Last Load (gal)</p>
                </div>
              </div>

              {/* Per-load mix preview (matches the printed PDF). */}
              {loaderWorksheet.loads[0]?.products.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-gray-200">
                        <th className="text-left py-2 px-2 font-medium text-secondary">Product</th>
                        {loaderWorksheet.loads.map((l) => (
                          <th key={l.load_number} className="text-right py-2 px-2 font-medium text-secondary whitespace-nowrap">
                            Load {l.load_number}
                            <span className="block text-[10px] font-normal">
                              {l.volume.toLocaleString()} gal{l.is_partial ? ' (partial)' : ''}
                            </span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {loaderWorksheet.loads[0].products.map((p, pi) => (
                        <tr key={pi} className="border-b border-gray-100">
                          <td className="py-1.5 px-2 text-nav-dark">{p.product_name}{p.unit ? ` (${p.unit})` : ''}</td>
                          {loaderWorksheet.loads.map((l) => (
                            <td key={l.load_number} className="text-right py-1.5 px-2 text-nav-dark">
                              {previewAmountText(loaderWorksheet, pi, l)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3">
              <p className="text-sm font-medium text-amber-800">Loads cannot be calculated</p>
              <p className="text-xs text-amber-700 mt-0.5">{loaderWorksheet.invalid_reason}</p>
            </div>
          )}

          <div className="mt-4">
            <label className="block text-sm font-medium text-nav-dark mb-1">Loader Comment</label>
            <textarea
              value={loaderComment}
              onChange={(e) => setLoaderComment(e.target.value)}
              rows={2}
              disabled={!canEdit}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green resize-none disabled:bg-gray-50"
              placeholder="Instructions for the loader (mix order, etc.)..."
            />
          </div>
            </>
          ) : (
            <LoaderWorksheetsPanel
              jobId={id!}
              vehicles={vehicles}
              jobVehicleId={vehicleId || null}
              totalAcres={totalAcres}
              products={loaderPanelProducts(chemRows)}
              defaultCarrierRateGpa={!Number.isNaN(parsedCarrierRate) ? parsedCarrierRate : null}
              legacyWorksheet={{
                vehicleId: vehicleId || null,
                capacityGal: effectiveCapacity,
                carrierRateGpa: !Number.isNaN(parsedCarrierRate) ? parsedCarrierRate : null,
                comment: loaderComment || null,
              }}
              legacyContent={
                <LegacyLoaderWorksheet
                  carrierRateGpa={carrierRateGpa}
                  carrierRateLabel={!isCrew ? carrierRateSourceLabel(carrierRateGpa, carrierRateOrigin) : null}
                  onCarrierRateChange={handleCarrierRateEdit}
                  loaderVesselId={loaderVesselId}
                  loaderVesselOptions={loaderVesselOptions}
                  onVesselChange={(selectedVesselId) => {
                    setLoaderVesselId(selectedVesselId);
                    setTankCapacity(capacityForLoaderVesselSelection(selectedVesselId, loaderVesselOptions));
                  }}
                  tankCapacity={tankCapacity}
                  onTankCapacityChange={setTankCapacity}
                  assignedVehicleCapacity={assignedVehicleCapacity}
                  assignedVehicleName={savedVehicleName}
                  assignedVehicleCapacityUnit={assignedVehicleCapacityUnit}
                  loaderWorksheet={loaderWorksheet}
                  loaderComment={loaderComment}
                  onLoaderCommentChange={setLoaderComment}
                  canEdit={canEdit}
                />
              }
              // The worksheet editor keeps its own draft and saves it separately; a Start lock would close it and drop that draft.
              canEdit={canEditUnlessStarting}
              displayMode={loaderDisplayMode}
              onDisplayModeChange={setLoaderDisplayMode}
            />
          )}
          </div>
        </SectionCard>

      {/* ─────────────── APPLIED INFO ─────────────── */}
        <SectionCard id="job-applied" icon={<ClipboardList className="w-5 h-5" />} title="Applied Info">
          {id && profile && !isNew && !isDeleted && status !== 'cancelled' && isEditable
            && hasPageAccess(role, profile.denied_pages ?? [], 'jobs')
            && hasPageAccess(role, profile.denied_pages ?? [], 'program-tracker') && (
            // The start may remove a link, so the panel is read again once the job is started.
            <PayerProgramLinks key={jobIsPlanned ? 'planned' : 'started'} jobId={id} actorId={profile.id} />
          )}
          {/* As-applied entry records (#17): MANY per job — applicator, vehicle,
              date. This is the Phase-2 foundation that #18 (acres), #19
              (weather), #20 (tach), #21 (crew) extend off each record's id.
              Only available once the job is saved (records reference a job_id). */}
          <div id="job-field-work" className="scroll-mt-32 p-4 sm:p-5">
            {isNew ? (
              <p className="text-sm text-secondary py-2">
                Save the job first, then add as-applied entries (applicator, vehicle, date).
              </p>
            ) : isBatchJob && isEditable && profile && hasPageAccess(role, profile.denied_pages ?? [], 'jobs') ? (
              // Batch jobs log passes on the phone and close here; the legacy editor's writes are refused on them.
              <FieldWorkReview key={id} onWritten={onJobWritten} onRead={onJobRead} jobId={id!} actorId={profile.id} applicators={applicators} vehicles={vehicles}
                isAdmin={isAdmin} hasUnsavedEdits={isDirty} chemicalsLoading={loadingRecipe || loadingProgram} shownCustomerId={customerId} goToBilling={goToBilling}
                onPassesRead={onPassesRead} onPassSaved={() => setFieldWorkVersion((n) => n + 1)} />
            ) : (
              <AppliedRecordsManager
                jobId={id!}
                applicators={applicators}
                vehicles={vehicles}
                jobVehicleId={vehicleId || null}
                jobFields={fieldRows
                  .filter((f) => f.field_id)
                  .map((f) => ({
                    field_id: f.field_id,
                    field_name: f.field_name,
                    acres: parseFloat(f.acres_to_treat) || 0,
                  }))}
                totalAcres={totalAcres}
                fieldCentroid={jobFieldCentroid}
                canEdit={canEdit}
                performedBy={profile?.id ?? null}
                onPassesRead={onPassesRead}
              />
            )}
          </div>

          {/* #3206: tank mismatch flags for the office on open and closed jobs; the database decides who may read and accept.
              isEditable is the role check (admin or sales rep), not the job's status, so closed jobs show the panel too. */}
          {!isNew && id && profile && isEditable && (
            <div className="border-t border-gray-100 p-4 sm:p-5 empty:hidden">
              <TankMismatchFlags key={id} jobId={id} actorId={profile.id} isAdmin={isAdmin} vehicles={vehicles} workVersion={fieldWorkVersion} />
            </div>
          )}

          {/* Completion weather snapshot (legacy job_applied_info, 1:1) — set by
              Complete Job. Distinct from the per-pass as-applied entries above. */}
          <div className="border-t border-gray-100 p-4 sm:p-5">
            <h3 className="font-heading text-lg font-semibold text-nav-dark mb-3">Completion Weather Snapshot</h3>
            {!isNew && isBatchJob ? (
              <p className="text-sm text-secondary py-2">On a tank job the weather is recorded with each pass, in the list above.</p>
            ) : !isNew && (status === 'completed' || status === 'invoiced') ? (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div><span className="text-xs text-secondary">Wind Speed</span><p className="font-medium">{appliedInfo.wind_speed || '-'} mph</p></div>
                <div><span className="text-xs text-secondary">Wind Direction</span><p className="font-medium">{appliedInfo.wind_direction || '-'}</p></div>
                <div><span className="text-xs text-secondary">Temperature</span><p className="font-medium">{appliedInfo.temperature || '-'}&deg;F</p></div>
                <div><span className="text-xs text-secondary">Humidity</span><p className="font-medium">{appliedInfo.humidity || '-'}%</p></div>
                <div><span className="text-xs text-secondary">Actual Gallons</span><p className="font-medium">{appliedInfo.actual_gallons_applied || '-'}</p></div>
                {appliedInfo.notes && (
                  <div className="col-span-2 md:col-span-3"><span className="text-xs text-secondary">Notes</span><p className="font-medium">{appliedInfo.notes}</p></div>
                )}
              </div>
            ) : (
              <p className="text-sm text-secondary py-2">
                {canComplete
                  ? 'Applied weather + actual data is captured when you Complete the job.'
                  : 'Applied information is recorded once the job is started and completed.'}
              </p>
            )}
          </div>
        </SectionCard>

      {/* ─────────────── MAP / LOGS (#16) ─────────────── */}
          {isNew || !id ? (
            <SectionCard id="job-map" icon={<MapIcon className="w-5 h-5" />} title="Field Map">
              <p className="text-sm text-secondary text-center py-6">
                Save this job first to see its field map.
              </p>
            </SectionCard>
          ) : (
            <Suspense
              fallback={
                <SectionCard id="job-map" icon={<MapIcon className="w-5 h-5" />} title="Field Map">
                  <p className="text-sm text-gray-500 py-10 text-center">Loading map…</p>
                </SectionCard>
              }
            >
              <JobFieldMap jobId={id} refreshKey={baselineSettleTick} />
            </Suspense>
          )}
          {isNew || !id ? (
            <SectionCard id="job-logs" icon={<Paperclip className="w-5 h-5" />} title="Attached Log Files">
              <p className="text-sm text-secondary text-center py-6">
                Save this job first to attach log files.
              </p>
            </SectionCard>
          ) : (
            // Codex #16 P2: the RLS lets the assigned applicator attach/delete their
            // OWN logs (they hold the GPS/equipment files), so the upload/delete
            // controls must be available to them too — not just admin/sales. The
            // DELETE policy still restricts an applicator to files they uploaded.
            <JobAttachments
              jobId={id}
              canEdit={!isDeleted && (isEditable || (role === 'applicator' && applicatorId === profile?.id))}
            />
          )}

        {/* ── Customer Notifications log (#40 pre-application notice) ── */}
        <SectionCard
          id="job-notifications"
          icon={<Bell className="w-5 h-5" />}
          title="Customer Notifications"
          action={
            <div className="flex items-center gap-2">
              {/* #40 Codex P2: a PRE-application notice only on a not-yet-applied job
                  (scheduled / in_progress); hidden on completed / invoiced / cancelled. */}
              {takesPreNotice && (
                <Button icon={<Bell className="w-4 h-4" />}
                  size="sm"
                  variant={preSendCopy.isResend ? 'secondary' : 'primary'}
                  onClick={() => otherRep.ask(() => void openPreNotice())}
                  loading={sendingPreNotice}
                  // #40 MED (Codex review): block until the log has SUCCESSFULLY loaded.
                  // A still-loading OR failed load would label a re-send as a first send.
                  // notificationsLoaded fails closed; the press reads the log again.
                  disabled={sendingPreNotice || jobChangeUnderWay || loadingNotifications || !notificationsLoaded}
                >
                  {preSendCopy.buttonLabel}
                </Button>
              )}
              {/* #41: a POST-application notice only on an APPLIED job (completed /
                  invoiced); hidden on scheduled / in_progress / cancelled / ended unsprayed. Same
                  fail-closed gating + re-send safety as the pre control above. */}
              {officeCanChange && !isNew && id && (status === 'completed' || status === 'invoiced') && !endedUnsprayed && (
                <Button icon={<Bell className="w-4 h-4" />}
                  size="sm"
                  variant={postSendCopy.isResend ? 'secondary' : 'primary'}
                  onClick={() => otherRep.ask(() => void postNotice.press())}
                  loading={postNotice.busy}
                  disabled={postNotice.busy || loadingNotifications || !notificationsLoaded}
                >
                  {postSendCopy.buttonLabel}
                </Button>
              )}
            </div>
          }
        >
          <div className="p-4 sm:p-5">
          {isNew || !id ? (
            <p className="text-sm text-secondary text-center py-6">
              Save this job first to send and track customer notifications.
            </p>
          ) : loadingNotifications ? (
            <p className="text-sm text-gray-500 py-6 text-center">Loading notifications…</p>
          ) : notificationsLoadError ? (
            <div className="text-center py-6">
              <p className="text-sm text-red-600">Couldn't load the notification log.</p>
              <p className="text-xs text-secondary mt-1">Sending is disabled until it loads, so an already-sent notice isn't duplicated.</p>
              <Button size="sm" variant="secondary" className="mt-3" onClick={() => void loadJobNotifications()}>Retry</Button>
            </div>
          ) : jobNotifications.length === 0 ? (
            <p className="text-sm text-secondary text-center py-6">
              {isCrew ? 'The office can see which notices were sent.' : 'No notifications have been sent yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="phone-stack w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-medium text-secondary border-b border-gray-200">
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Recipient</th>
                    <th className="py-2 pr-3">Channel</th>
                    <th className="py-2 pr-3">Sent</th>
                    <th className="py-2 pr-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {jobNotifications.map((n) => (
                    <tr key={n.id} className="border-b border-gray-100 last:border-0">
                      <td className="py-2 pr-3">
                        <Badge variant={n.notification_type === 'pre' ? 'info' : 'success'}>
                          {n.notification_type === 'pre' ? 'Pre' : 'Post'}
                        </Badge>
                      </td>
                      <td data-label="Recipient" className="py-2 pr-3 text-charcoal">
                        <div className="min-w-0 break-words">
                          <div className="font-medium">{n.customer?.farm_name ?? 'Customer'}</div>
                          <div className="text-xs text-secondary">{n.recipient_email || 'no email on file'}</div>
                        </div>
                      </td>
                      <td data-label="Channel" className="py-2 pr-3 capitalize text-secondary">{n.channel}</td>
                      <td data-label="Sent" className="py-2 pr-3 text-secondary">
                        {n.sent_at ? new Date(n.sent_at).toLocaleString() : '—'}
                      </td>
                      <td data-label="Status" className="py-2 pr-3">
                        <Badge variant={n.status === 'sent' ? 'success' : 'danger'}>
                          {n.status === 'sent' ? 'Sent' : 'Failed'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-xs text-secondary">
            {isCrew
              ? 'Notifications go out by email: before spraying to the farms the office confirms, after spraying to the job’s payers.'
              : "The pre- and post-notification messages are configured in Settings (editable wording) and go out by email: the pre-notification to the farms its window lists as getting the email, the post-notification to the job's billed customer(s). This history carries over to the job's field-application invoice."}
          </p>
          </div>
        </SectionCard>

        {/* ── Job notes / memos (internal) ── */}
        <SectionCard id="job-notes" icon={<StickyNote className="w-5 h-5" />} title="Job Notes & Memos">
          <div className="space-y-4 p-4 sm:p-5">
            <div>
              <label className="block text-sm font-medium text-nav-dark mb-1">Job Notes</label>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} disabled={!canEdit}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green resize-none disabled:bg-gray-50"
                placeholder="Job notes..." />
            </div>
            <div>
              <label className="block text-sm font-medium text-nav-dark mb-1">Additional Info</label>
              <textarea value={additionalInfo} onChange={(e) => setAdditionalInfo(e.target.value)} rows={2} disabled={!canEdit}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green resize-none disabled:bg-gray-50"
                placeholder="Gate codes, directions, customer requests..." />
            </div>
            {!isCrew && (
            <div>
              <label className="block text-sm font-medium text-nav-dark mb-1">
                Internal Job/Invoice Memo
                <span className="ml-2 text-xs font-normal px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">Not printed</span>
              </label>
              <textarea value={internalMemo} onChange={(e) => setInternalMemo(e.target.value)} rows={2} disabled={!canEdit}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green resize-none disabled:bg-gray-50"
                placeholder="Internal only — never appears on customer-facing documents." />
            </div>
            )}
            {!isNew && !isDeleted && (
              <p className="text-xs text-secondary">
                Print status: {' '}
                <span className="font-medium">{/* printed_at lives on the row; the list shows it */}Generate the WPS notice to mark this job printed.</span>
              </p>
            )}
          </div>
        </SectionCard>

      {/* Related Notes */}
      {!isNew && id && (
        <RelatedNotes
          entityType={'job' as LinkedEntityType}
          entityId={id}
          onCreateTask={() => setQuickTaskOpen(true)}
        />
      )}

      {reportFarm.dialog}

      {/* Complete Job Modal */}
      {/* #3439: while Complete is saving, the form is locked and cannot close, so nothing typed after submit is lost. */}
      <Modal open={showCompleteModal} onClose={() => { if (!completing) leaveCompleteForm(); }} closeDisabled={completing} title="Complete Job">
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (!completing && !fetchingWeather && completionAcres.validate()) setShowCompleteConfirm(true);
        }}>
          <fieldset disabled={completing} className="space-y-4 min-w-0">
          <p className="text-sm text-secondary">
            Record weather conditions and actual application data. This will create an application record and deduct inventory.
          </p>
          {unansweredCompletion && (
            <p role="status" className="p-2.5 rounded-lg bg-amber-50 text-xs text-nav-dark">
              The last try got no answer, so this job may already be completed. Press Complete Job to check. It sends the same entries again and never completes the job twice.
            </p>
          )}
          <fieldset disabled={unansweredCompletion !== null} className="space-y-4 min-w-0">
          {!unansweredCompletion && (entriesKept || completionAcres.edited || Object.values(appliedInfo).some(Boolean)) && (
            <div className={`flex flex-wrap items-center gap-2 text-xs text-nav-dark ${entriesKept ? 'justify-between p-2.5 rounded-lg bg-amber-50' : 'justify-end'}`}>
              {entriesKept && <span>These are the entries from your last try. Check them before completing.</span>}
              {/* A weather reply still on its way would write back into the cleared form (Sol r1). */}
              <Button size="sm" variant="ghost" disabled={fetchingWeather} onClick={() => {
                setAppliedInfo(NO_APPLIED_INFO);
                completionAcres.clear();
                forgetFetchedWeather();
                setCompleteDraftKept(false);
              }}>Clear entries</Button>
            </div>
          )}
          {(completionAcres.review?.status ?? status) === 'scheduled' && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg bg-blue-50 text-xs text-blue-800">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span>This job hasn&apos;t been started yet &mdash; completing it will mark it started and finished in one step (for a job sprayed earlier and recorded now).</span>
            </div>
          )}
          <CompletionAcresFields acres={completionAcres} locked={completing || fetchingWeather || unansweredCompletion !== null} />
          {/* Only for a job sprayed today: the current weather is not the weather of an earlier day. */}
          {completionFieldCentroid && completionAcres.sprayedOn === todayInBusinessTz() && (
            <Button icon={<CloudSun className="w-4 h-4" />} variant="ghost" size="sm" onClick={() => void completionWeather.lookUp(completionFieldCentroid)} loading={fetchingWeather}>
              
              Use current weather at {completionField?.name}
            </Button>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Input label="Wind Speed (mph)" type="number" step="any" value={appliedInfo.wind_speed}
              onChange={(e) => completionWeather.type('wind_speed', e.target.value)} />
            <Input label="Wind Direction" value={appliedInfo.wind_direction}
              onChange={(e) => completionWeather.type('wind_direction', e.target.value)} placeholder="e.g. NW" />
            <Input label="Temperature (&deg;F)" type="number" step="any" value={appliedInfo.temperature}
              onChange={(e) => completionWeather.type('temperature', e.target.value)} />
            <Input label="Humidity (%)" type="number" step="any" value={appliedInfo.humidity}
              onChange={(e) => completionWeather.type('humidity', e.target.value)} />
            <div className="col-span-2">
              <Input label="Actual Gallons Applied" type="number" step="any" min={0} value={appliedInfo.actual_gallons_applied}
                onChange={(e) => setAppliedInfo({ ...appliedInfo, actual_gallons_applied: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className="block text-sm font-medium text-nav-dark mb-1">Notes</label>
              <textarea value={appliedInfo.notes} onChange={(e) => setAppliedInfo({ ...appliedInfo, notes: e.target.value })}
                rows={2} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg resize-none" />
            </div>
          </div>
          </fieldset>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={leaveCompleteForm}>Cancel</Button>
            <Button type="submit" icon={<Check className="w-4 h-4" />} loading={completing} disabled={completing || fetchingWeather || !completionAcres.ready}>
              Complete Job
            </Button>
          </div>
          </fieldset>
        </form>
      </Modal>

      {/* Load Recipe Modal */}
      <Modal open={showRecipeModal} onClose={cancelChemLoad} title="Select Recipe">
        <div className="space-y-4">
          <p className="text-sm text-secondary">
            Load a saved tank-mix recipe's products (with rates and prices) into this job. A recipe does not store what unit a rate is in, so pick the Rate Unit on each line that has a rate. The lines stay editable — review them and Save the job to keep them.
          </p>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Recipe</label>
            <select
              value={selectedRecipeId}
              onChange={(e) => setSelectedRecipeId(e.target.value)}
              disabled={loadingRecipe}
              aria-label="Select recipe"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            >
              <option value="">Select recipe...</option>
              {recipes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Load mode</label>
            <div className="flex gap-4">
              <label className="flex items-center gap-1.5 text-sm text-secondary">
                <input type="radio" name="recipeMode" checked={recipeMode === 'replace'} disabled={loadingRecipe}
                  onChange={() => setRecipeMode('replace')} />
                Replace current chemicals
              </label>
              <label className="flex items-center gap-1.5 text-sm text-secondary">
                <input type="radio" name="recipeMode" checked={recipeMode === 'append'} disabled={loadingRecipe}
                  onChange={() => setRecipeMode('append')} />
                Add to current chemicals
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={cancelChemLoad}>Cancel</Button>
            <Button icon={<Beaker className="w-4 h-4" />} onClick={handleLoadRecipe} disabled={!selectedRecipeId} loading={loadingRecipe}>
              Load Recipe
            </Button>
          </div>
        </div>
      </Modal>

      {/* P2-4: Load Crop Program Modal (append-only) */}
      <Modal open={showProgramModal} onClose={cancelChemLoad} title="Load Crop Program">
        <div className="space-y-4">
          <p className="text-sm text-secondary">
            Add a saved crop program's products (with their per-acre rates) to this job. The lines are <strong>added</strong> to the current chemicals and stay editable — review them and Save the job to keep them. Programs matching this job's crop are listed first.
          </p>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Program</label>
            <select
              value={selectedProgramId}
              onChange={(e) => setSelectedProgramId(e.target.value)}
              disabled={loadingProgram}
              aria-label="Select crop program"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            >
              <option value="">Select program...</option>
              {orderProgramsForJob(cropPrograms, fieldRows.map((f) => f.crop)).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.crop_type} {p.season} ({p.items.length} product{p.items.length === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={cancelChemLoad}>Cancel</Button>
            <Button icon={<Sprout className="w-4 h-4" />} onClick={() => loadProgramById(selectedProgramId)} disabled={!selectedProgramId || loadingProgram} loading={loadingProgram}>
              Load Program
            </Button>
          </div>
        </div>
      </Modal>

      {/* Save As Recipe Modal */}
      <Modal open={showSaveRecipeModal} onClose={() => { if (!savingRecipe) setShowSaveRecipeModal(false); }} title="Save as Recipe">
        <div className="space-y-4">
          <p className="text-sm text-secondary">
            Save this job's chemical lines as a reusable recipe. Products, rates, totals with their units, and prices are stored. A rate's own unit is not, so you pick the Rate Unit again when you load the recipe.
          </p>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">New Recipe Name *</label>
            <Input
              type="text"
              value={newRecipeName}
              onChange={(e) => setNewRecipeName(e.target.value)}
              disabled={savingRecipe}
              placeholder="e.g., Corn Pre-Emerge Standard"
            />
          </div>
          <RecipeFixedTotals rows={chemRows} choices={recipeTotalChoices} onChange={setRecipeTotalChoices} disabled={savingRecipe} />
          <p className="text-xs text-secondary">
            {chemRowsToRecipeItems(chemRows).length} product{chemRowsToRecipeItems(chemRows).length === 1 ? '' : 's'} will be saved.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setShowSaveRecipeModal(false)} disabled={savingRecipe}>Cancel</Button>
            <Button icon={<BookmarkPlus className="w-4 h-4" />} onClick={handleSaveAsRecipe} disabled={!newRecipeName.trim()} loading={savingRecipe}>
              Save Recipe
            </Button>
          </div>
        </div>
      </Modal>

      <PrintOptionsDialog
        open={printOptionsOpen}
        onClose={() => setPrintOptionsOpen(false)}
        onPrint={handleGenerateSheet}
      />

      {/* §5: block-mode over-label-rate admin override — a required reason; logs it then
          saves. Only reached in 'block' mode for an admin. Never a hard wall. */}
      <Modal open={showOverrideModal} onClose={() => { if (!saving) setShowOverrideModal(false); }} title="Over-label-rate override">
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 bg-amber-50 rounded-lg">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-sm text-amber-800">
              {guardrailState.overRateCount} chemical line(s) exceed the product&rsquo;s maximum label rate
              {guardrailState.overRateProducts.length > 0 && <> (<strong>{guardrailState.overRateProducts.join(', ')}</strong>)</>}.
              The guardrail is set to <strong>block</strong>, so saving requires an admin override. Your reason is logged for the audit trail.
            </p>
          </div>
          <div>
            <label htmlFor="job-override-reason" className="block text-sm font-medium text-gray-700 mb-1">
              Reason for the override <span className="text-red-600">*</span>
            </label>
            <textarea
              id="job-override-reason"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              rows={3}
              placeholder="e.g., Split application across two passes; per-pass rate is within label."
              className="w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-200"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" onClick={() => setShowOverrideModal(false)} disabled={saving}>Cancel</Button>
            <Button variant="primary" onClick={handleOverrideConfirm} loading={saving} disabled={saving || !overrideReason.trim()}>
              Override &amp; Save
            </Button>
          </div>
        </div>
      </Modal>

      {!isNew && id && (
        <QuickTaskModal
          open={quickTaskOpen}
          onClose={() => setQuickTaskOpen(false)}
          entityType={'job' as LinkedEntityType}
          entityId={id}
          prefillTitle={`Issue: Job ${jobNumber || id.slice(0, 8)}`}
          prefillContent={`Customer: ${customers.find(c => c.id === customerId)?.farm_name || 'Unknown'}`}
        />
      )}

      {/* Expired-license warning (B5, #3541) */}
      <ConfirmModal
        open={showLicenseOverrideConfirm}
        onClose={() => { pendingLicenseSaveRef.current = null; setShowLicenseOverrideConfirm(false); }}
        onConfirm={confirmExpiredLicense}
        title="Applicator License Expired"
        message="This applicator's license has expired. Save the job and assign them anyway? This is recorded in the job history."
        confirmLabel="Assign Anyway"
        variant="warning"
        loading={saving}
      />

      <ConfirmModal
        open={showCompleteConfirm}
        onClose={() => setShowCompleteConfirm(false)}
        onConfirm={() => { setShowCompleteConfirm(false); handleComplete(); }}
        title="Complete Job"
        message={completionAcres.review && completionAcres.checked && completionAcres.sprayedOn
          ? confirmAcresMessage(completionAcres.review, completionAcres.checked, completionAcres.sprayedOn)
          : 'Complete this job? This will deduct inventory and create application records.'}
        confirmLabel="Complete Job"
        variant="warning"
        loading={completing}
      />

      {/* Cancel Job Confirm */}
      <ConfirmModal
        open={showCancelConfirm}
        onClose={() => setShowCancelConfirm(false)}
        onConfirm={() => { setShowCancelConfirm(false); handleCancelJob(); }}
        title="Cancel Job"
        message="Cancel this job? This action cannot be undone."
        confirmLabel="Cancel Job"
        variant="danger"
        loading={cancelling}
      />

      {/* Transfer to Invoice Confirm */}
      <BillJobConfirmModal
        jobId={id ?? null}
        open={showTransferConfirm}
        onClose={() => setShowTransferConfirm(false)}
        onConfirm={() => { setShowTransferConfirm(false); handleTransferToInvoice(); }}
        title="Transfer to Invoice"
        message={isMultiOwner
          ? 'This job has fields billed to more than one owner. Transfer to Invoice creates a separate invoice for each owner, billing each owner their acre share of every chemical line and of any spraying fee.'
          // 20270226150000 (Sol r9, Mason 2026-11-22): no payer named; the server bills the split saved at transfer time.
          : "Transfer this job to an invoice for the customer set on its fields' billing split? This will create a new invoice from the job chemicals."}
        confirmLabel="Transfer to Invoice"
        variant="warning"
        loading={transferring}
      />

      {/* #40: Send Pre-Notification Confirm (customer-facing — explicit confirm): the farms, the job's day, what to check first and
          who was told before. Here with the page's other windows, never inside a sticky column, where Send could not be pressed.
          A look that ends after the job was cancelled, completed, deleted or changed elsewhere opens nothing. */}
      <ConfirmModal
        open={wpsToCheck !== null && wpsToCheck.jobId === id}
        onClose={() => setWpsToCheck(null)}
        onConfirm={() => { setWpsToCheck(null); void markWpsPrinted(); }}
        title="Did every WPS file arrive?"
        message={`The notice is ${wpsToCheck?.files} files, one for each farm. Check your downloads: the browser may have held some back. If one is missing, choose Not all, let this page download several files, and print again.`}
        confirmLabel={`All ${wpsToCheck?.files} arrived`}
        cancelLabel="Not all"
        variant="warning"
      />
      <ConfirmModal
        open={askedPreNotice !== null && takesPreNotice}
        onClose={() => setAskedPreNotice(null)}
        onConfirm={() => { setAskedPreNotice(null); if (askedPreNotice) void handleSendPreNotification(askedPreNotice); }}
        title={preSendCopy.confirmTitle}
        message={askedPreNotice ? `${askedPreNotice.changed}${askedPreNotice.words}` : ''}
        confirmLabel={preSendCopy.confirmLabel}
        variant="warning"
        loading={jobChangeUnderWay}
      />

      {/* #41: Send Post-Notification Confirm (customer-facing — explicit confirm). On
          a RE-SEND (the job already has 'sent' post rows) the title/copy/label switch
          to an explicit warning that confirming notifies those customers a SECOND time
          (no silent duplicate; deliberate re-send must be informed). */}
      <ConfirmModal
        open={postNotice.windowOpen && (postNotice.working !== null || officeCanChange)}
        loading={postNotice.working !== null}
        onClose={postNotice.close}
        onConfirm={() => void postNotice.confirm()}
        title={postSendCopy.confirmTitle}
        message={postNotice.working ?? `${postNotice.asking?.changed ?? ''}${postSendCopy.confirmMessage}`}
        confirmLabel={postSendCopy.confirmLabel}
        variant="warning"
      />

      {/* U13 (#15-21/#111): job-scoped Dispatch Locations wizard. */}
      <DispatchWizard
        open={dispatchWizardOpen}
        onClose={() => setDispatchWizardOpen(false)}
        locations={dispatchWizardLocations}
        initialSelectedIds={dispatchWizardLocations.map((l) => l.jobFieldId)}
        applicators={applicators
          .filter((a) => a.role === 'applicator')
          .map((a) => ({ id: a.id, full_name: a.full_name }))}
        crews={groundCrews}
        performedBy={profile?.id || ''}
        onDispatched={(sent) => {
          setDispatchWizardOpen(false);
          // Our own dispatch is not someone else's change: move just those locations' dispatch strings forward.
          // A late reply after the user moved to another job must not touch that job's version.
          const v = loadedJobVersionRef.current;
          if (v && routeIdRef.current === id) loadedJobVersionRef.current = withOwnDispatches(v, sent);
        }}
      />
    </div>
    </OtherRepWarningContext>
  );
}
