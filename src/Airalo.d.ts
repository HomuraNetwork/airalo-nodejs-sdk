declare module "@homuranetwork/airalo-sdk" {
  export const refundReasons: readonly string[];
  /** Absolute times in Unix milliseconds. A cooldown may outlive a token. */
  export type TokenRecord = {
    token: string;
    expiresAt: number;
    refreshAt: number;
    retryAt?: number;
  } | { retryAt: number } | null;

  export interface AuthenticationError extends Error {
    phase: "authentication";
    businessRequestDispatched: false;
    code?: string;
    statusCode?: number;
    retryAt?: number;
  }

  export interface TokenCache {
    /** Return null on a miss. Reject on storage failure or cancellation. */
    read(key: string, signal: AbortSignal): Promise<TokenRecord>;
    /** Lock key across processes, read latest, call change once, commit and return its result. Roll back and rethrow callback errors unchanged. */
    update(
      key: string,
      change: (latest: TokenRecord) => Promise<TokenRecord>,
      signal: AbortSignal,
    ): Promise<TokenRecord>;
  }

  export interface AiraloConfig {
    tokenCache?: TokenCache;
    /** Local positive cache in seconds. Defaults to 30. Zero rechecks every time. */
    tokenCacheRecheckSeconds?: number;
    /** Cancels token acquisition and its shared adapter transaction. */
    authSignal?: AbortSignal;
    /** OAuth I/O only, default 20 seconds, also bounded by timeoutSeconds. */
    tokenTimeoutSeconds?: number;
    tokenCacheTimeoutMs?: number;
    tokenRefreshSeconds?: number;
    pibPerSecond?: number;
    usagePerSecond?: number;
    client_id: string;
    client_secret: string;
    http_headers?: string[];
    timeoutSeconds?: number;
    checkReady?: () => Promise<void>;
    beforeRequest?: () => void;
  }

  export interface PackageOperator {
    title: string;
    is_roaming: boolean;
    info: string[];
  }

  export interface Prices {
    net_price?: Record<string, number> | null;
    recommended_retail_price?: Record<string, number>;
  }

  export interface Package {
    package_id: string;
    slug: string;
    prices?: Prices;
    is_fair_usage_policy: boolean;
    fair_usage_policy: string | null;
    type: string;
    price: number;
    net_price: number | null;
    amount: number;
    day: number;
    is_unlimited: boolean;
    title: string;
    data: string;
    short_info: string | null;
    voice: number | null;
    text: number | null;
    plan_type: string;
    activation_policy: string;
    operator: PackageOperator;
    countries: string[];
    image: string | null;
    other_info: any;
  }

  export interface RefundRequest {
    iccids: string[];
    reason: string;
    notes?: string;
    email?: string;
  }

  export interface RefundResponse {
    data: { refund_id: string; created_at: string };
    meta: { message: string };
  }

  export interface SimUsageResponse {
    data: {
      updated_at?: string | number;
      last_updated_at?: string | number;
      timestamp?: string | number;
      remaining: number; // Remaining data in MB
      total: number; // Total data in MB
      expired_at: string | null; // Expiry timestamp
      is_unlimited: boolean | null; // If the data is unlimited
      status: string; // Current status (ACTIVE, FINISHED, etc.)
      remaining_voice: number; // Remaining voice usage
      remaining_text: number; // Remaining text usage
      total_voice: number; // Total voice usage
      total_text: number; // Total text usage
    };
    meta: {
      message: string; // Success or error message
    };
  }

  export class UsageError extends Error {
    constructor(error?: unknown);
    readonly code: "USAGE_REQUEST_FAILED" | "USAGE_DATA_MISSING" | "USAGE_DEFERRED";
    readonly statusCode?: number;
    readonly requestCode?: string;
    readonly retryAt?: number;
  }

  export interface UsageBulkOptions {
    concurrency?: number;
    bypassCache?: boolean;
    signal?: AbortSignal;
  }

  export type UsageResult =
    | { id: string; ok: true; data: Partial<SimUsageResponse["data"]> }
    | { id: string; ok: false; error: UsageError };

  export interface UsageBulkResponse {
    results: UsageResult[];
  }

  export interface SimUsageBulkResponse {
    [iccid: string]: SimUsageResponse["data"] | Error | null;
  }

  export interface SimTopupResponse {
    data: Array<{
      id: string;
      type: string;
      price: number;
      amount: number;
      day: number;
      is_unlimited: boolean;
      title: string;
      data: string; // Amount of data in GB
      short_info: string | null;
      voice: number | null;
      text: number | null;
      net_price: number | null; // Net price after any deductions
    }>;
  }

  export interface SimPackageHistoryResponse {
    data: Array<{
      id: number;
      status: string;
      remaining: number;
      activated_at: string; // ISO 8601 format of activation date
      expired_at: string | null; // ISO 8601 format of expiration date
      finished_at: string | null;
      package: any;
    }>;
  }

  export interface PackagePageOptions {
    page?: number | null;
    pageSize?: number;
    concurrency?: number;
    maxPages?: number | null;
  }

  export interface CatalogItem {
    id: string;
    type: string;
    title: string;
    amount: number;
    day: number;
    is_unlimited: boolean;
    is_fair_usage_policy?: boolean;
    fair_usage_policy?: string | null;
    prices?: Prices;
    price?: number;
    net_price?: number | null;
    [field: string]: unknown;
  }

  export interface CatalogGroup {
    slug: string;
    country_code?: string | null;
    title: string;
    operators: Array<{
      title: string;
      countries?: Array<{ country_code: string }>;
      packages: CatalogItem[];
      [field: string]: unknown;
    }>;
    [field: string]: unknown;
  }

  export interface PackagePages extends PackageResponse<CatalogGroup> {
    meta: { last_page: number; current_page?: number; total?: number };
    pricing?: unknown;
    parallel: boolean;
    pageSize: number;
    pageConcurrency: number;
    pagesFetched: number;
    pagesAvailable: number;
    pagesCapped: boolean;
  }

  export interface PackageResponse<T = Package> {
    data: T[];
    pricing?: unknown;
    meta?: {
      message?: string;
      last_page?: number;
    };
  }

  export interface TopupOrderResponse {
    id: number;
    code: string;
    package_id: string;
    currency: string;
    quantity: number;
    type: string;
    description: string;
    esim_type: string;
    validity: number;
    package: string | null;
    data: string;
    price: number;
    text: number | null;
    voice: number | null;
    net_price: number | null;
    created_at: string;
    manual_installation: string;
    qrcode_installation: string;
    installation_guides: Record<string, string>;
  }

  export interface CreateTopupResponse {
    data: TopupOrderResponse;
    meta?: {
      message: string;
    };
  }

  export class Cached {
    static readonly CACHE_KEY: string;
    static readonly TTL: number;
    static readonly cachePath: string;

    static get<T>(
      work: (() => Promise<T>) | (() => T) | T,
      cacheName: string,
      ttl?: number,
    ): Promise<T>;

    static setCachePath(path: string): void;
    static getCachePath(): string;
    static clearCache(): Promise<void>;

    private static init(): Promise<void>;
    private static getID(key: string): string;
  }

  export interface EsimCloudShare {
    to_email: string;
    sharing_option: ("link" | "pdf")[];
    copy_address?: string[];
  }

  export interface OrderPayload {
    package_id: string;
    quantity: number;
    type: string;
    description?: string;
    webhook_url?: string;
  }

  export interface OrderResponse {
    data: {
      id: number;
      code: string;
      currency: string;
      package_id: string;
      quantity: number;
      type: string;
      description: string;
      esim_type: string;
      validity: number;
      package: string;
      data: string;
      price: number;
      created_at: string;
      manual_installation: string;
      qrcode_installation: string;
      installation_guides: Record<string, string>;
      text: number | null;
      voice: number | null;
      net_price: number | null;
      sims: Array<{
        id: number;
        created_at: string;
        iccid: string;
        lpa: string;
        imsis: any;
        matching_id: string;
        qrcode: string;
        qrcode_url: string;
        airalo_code: string | null;
        apn_type: string;
        apn_value: string | null;
        is_roaming: boolean;
        confirmation_code: string | null;
        apn: {
          ios: {
            apn_type: string;
            apn_value: string | null;
          };
          android: {
            apn_type: string;
            apn_value: string | null;
          };
        };
        msisdn: string | null;
      }>;
    };
    meta: {
      message: string;
    };
  }

  export interface AsyncOrderResponse {
    data: {
      request_id: string;
      accepted_at: string;
    };
    meta: {
      message: string;
    };
  }

  export interface EsimVoucherInput {
    package_id: string;
    quantity: number;
  }

  export interface EsimVoucherOutputItem {
    package_id: string;
    codes: string[];
    booking_reference: string | null;
  }

  export interface EsimVouchersResponse {
    data: EsimVoucherOutputItem[];
    meta: {
      message: string;
    };
  }

  export interface VoucherInput {
    voucher_code?: string | null;
    usage_limit: number;
    amount: number;
    quantity: number;
    is_paid: boolean;
  }

  export interface VoucherOutputItem {
    id: number;
    code: string;
    usage_limit: number;
    amount: number;
    is_paid: boolean;
    created_at: string;
  }

  export interface VoucherResponse {
    data: VoucherOutputItem[][];
    meta: {
      message: string;
    };
  }

  export interface ExchangeRateResponse {
    data: {
      date: string;
      rates: Array<{
        from: string;
        mid: string;
        to: string;
      }>;
    };
    meta: {
      message: string;
    };
  }

  export interface InstallationSteps {
    steps: Record<string, string>;
    qr_code_data?: string;
    qr_code_url?: string;
    smdp_address_and_activation_code?: string;
    apn_type?: string;
    apn_value?: string | null;
    is_roaming?: boolean | null;
  }

  export interface DeviceInstructions {
    model: string | null;
    version: string | null;
    installation_via_qr_code: InstallationSteps;
    installation_manual: InstallationSteps;
    network_setup: InstallationSteps;
  }

  export interface InstructionsResponse {
    data: {
      instructions: {
        language: string;
        ios: DeviceInstructions[];
        android: DeviceInstructions[];
      };
    };
    meta: {
      message: string;
    };
  }

  export interface FutureOrderPayload {
    package_id: string;
    quantity: number;
    due_date: string; // in format "YYYY-MM-DD HH:mm"
    webhook_url?: string | null;
    description?: string | null;
    brand_settings_name?: string | null;
    to_email?: string | null;
    sharing_option?: ("link" | "pdf")[] | null;
    copy_address?: string[] | null;
  }

  export interface CancelFutureOrderPayload {
    request_ids: string[];
  }

  export interface FutureOrderResponse {
    data: {
      request_id: string;
      due_date: string;
      latest_cancellation_date: string;
    };
    meta: { message: string };
  }

  export interface CancelFutureOrderResponse {
    data: string[];
    meta: { message: string };
  }

  export interface ProductInformation {
    package_id: string;
    version_hash: string;
    product_name?: string;
    is_fair_usage_policy: boolean;
    fair_usage_policy?: string | null;
    throttle_threshold_mb?: number | null;
    throttled_download_speed_mbit?: string | null;
    throttled_upload_speed_mbit?: string | null;
    pib_version?: number | null;
    pib_version_pdf_link?: string | null;
    [field: string]: unknown;
  }

  export interface BulkOrderFailure {
    data: {
      error: string;
      statusCode?: number;
      providerCode?: string;
      code?: string;
      requiresOrderLookup?: boolean;
    };
    meta: { message: "error" };
  }
  export type BulkResult<T> = Record<string, T | BulkOrderFailure> | null;

  export interface CompatibleDevicesResponse {
    data: {
      os: string;
      brand: string;
      name: string;
    }[];
    meta: {
      message: string;
    };
  }

  export type NotificationType =
    "webhook_low_data" | "webhook_credit_limit" | "async_orders";
  export class Airalo {
    getOrders(options?: {
      description?: string;
      iccid?: string;
      page?: number;
      limit?: number;
      code?: string;
      createdAt?: string;
      status?: "completed" | "failed" | "partially_refunded" | "refunded";
    }): Promise<{ data: OrderResponse["data"][]; meta: { last_page: number } }>;
    getNotifications(): Promise<Array<{ type: string; contact_point: string }>>;
    subscribeNotification(
      type: NotificationType,
      url: string,
    ): Promise<unknown>;
    unsubscribeNotification(type: NotificationType): Promise<unknown>;
    simulateNotification(
      type: NotificationType,
      url?: string,
      iccid?: string,
      variant?:
        "data_75" | "data_90" | "expire_1" | "expire_3" | 50 | 70 | 80 | 90,
    ): Promise<unknown>;
    getProductInformation(slug: string): Promise<ProductInformation>;
    verifyWebhookSignature(
      hash: string,
      rawBody: string | Uint8Array,
    ): Promise<boolean>;
    getCompatibleDevices(): Promise<CompatibleDevicesResponse | null>;
    getSims(options?: {
      page?: number;
      limit?: number;
      iccid?: string;
      createdAt?: string;
      include?: string;
    }): Promise<{
      data: Array<{ iccid: string; [field: string]: unknown }>;
      meta: { last_page: number };
    }>;
    updateSimBrand(
      iccid: string,
      brand: string | null,
    ): Promise<{
      data: { brand_settings_name: string | null };
      meta: { message: string };
    }>;
    getFutureOrders(options?: {
      page?: number;
      status?: "pending" | "failed" | "retry";
      limit?: number;
      fromDueDate?: string;
      toDueDate?: string;
    }): Promise<{
      data: Array<
        FutureOrderResponse["data"] & {
          quantity: number;
          description: string | null;
          status: string;
          package_id: string;
        }
      >;
      meta: { last_page: number };
    }>;
    getSim(iccid: string): Promise<Record<string, unknown>>;
    checkDevice(model: string): Promise<boolean>;
    getBalances(): Promise<Array<{ amount: number; currency: string }>>;
    getOrder(id: string | number): Promise<OrderResponse>;
    getPackagePages(options?: PackagePageOptions): Promise<PackagePages>;
    constructor(config: AiraloConfig);
    initialize(): Promise<this>;

    getAllPackages<F extends boolean = false>(
      flat?: F,
      limit?: number | null,
      page?: number | null,
    ): Promise<PackageResponse<F extends true ? Package : CatalogGroup> | null>;
    getSimPackages<F extends boolean = false>(
      flat?: F,
      limit?: number | null,
      page?: number | null,
    ): Promise<PackageResponse<F extends true ? Package : CatalogGroup> | null>;
    getLocalPackages<F extends boolean = false>(
      flat?: F,
      limit?: number | null,
      page?: number | null,
    ): Promise<PackageResponse<F extends true ? Package : CatalogGroup> | null>;
    getGlobalPackages<F extends boolean = false>(
      flat?: F,
      limit?: number | null,
      page?: number | null,
    ): Promise<PackageResponse<F extends true ? Package : CatalogGroup> | null>;
    getCountryPackages<F extends boolean = false>(
      countryCode: string,
      flat?: F,
      limit?: number | null,
    ): Promise<PackageResponse<F extends true ? Package : CatalogGroup> | null>;

    // New SIM-related methods
    requestRefund(params: RefundRequest): Promise<RefundResponse>;
    getSimUsage(iccid: string): Promise<SimUsageResponse | null>;
    getUsageBulk(
      iccids: readonly string[],
      options?: UsageBulkOptions,
    ): Promise<UsageBulkResponse>;
    getSimUsageBulk(iccids: string[]): Promise<SimUsageBulkResponse>;
    getSimTopups(iccid: string): Promise<SimTopupResponse | null>;
    getSimPackageHistory(
      iccid: string,
    ): Promise<SimPackageHistoryResponse | null>;

    // Topup method
    topup(
      packageId: string,
      iccid: string,
      description?: string,
    ): Promise<CreateTopupResponse>;

    order(
      packageId: string,
      quantity: number,
      description?: string | null,
    ): Promise<OrderResponse>;
    orderWithEmailSimShare(
      packageId: string,
      quantity: number,
      esimCloud: EsimCloudShare,
      description?: string | null,
    ): Promise<OrderResponse>;
    orderAsync(
      packageId: string,
      quantity: number,
      webhookUrl?: string | null,
      description?: string | null,
    ): Promise<AsyncOrderResponse>;
    orderBulk(
      packages: Record<string, number>,
      description?: string | null,
    ): Promise<BulkResult<OrderResponse>>;
    orderBulkWithEmailSimShare(
      packages: Record<string, number>,
      esimCloud: EsimCloudShare,
      description?: string | null,
    ): Promise<BulkResult<OrderResponse>>;
    orderAsyncBulk(
      packages: Record<string, number>,
      webhookUrl?: string | null,
      description?: string | null,
    ): Promise<BulkResult<AsyncOrderResponse>>;

    // Voucher-related methods
    voucher(
      usageLimit: number,
      amount: number,
      quantity: number,
      isPaid?: boolean,
      voucherCode?: string | null,
    ): Promise<VoucherResponse>;

    esimVouchers(payload: {
      vouchers: EsimVoucherInput[];
    }): Promise<EsimVouchersResponse>;

    getExchangeRates(
      date?: string | null,
      source?: string | null,
      from?: string | null,
      to?: string | null,
    ): Promise<ExchangeRateResponse | null>;

    getSimInstructions(
      iccid: string,
      language?: string,
    ): Promise<InstructionsResponse | null>;

    // Future orders
    createFutureOrder(
      packageId: string,
      quantity: number,
      dueDate: string,
      webhookUrl?: string | null,
      description?: string | null,
      brandSettingsName?: string | null,
      toEmail?: string | null,
      sharingOption?: ("link" | "pdf")[] | null,
      copyAddress?: string[] | null,
    ): Promise<FutureOrderResponse>;

    cancelFutureOrder(requestIds: string[]): Promise<CancelFutureOrderResponse>;
  }

  export const AiraloStatic: Omit<Airalo, "initialize"> & {
    init(config: AiraloConfig): Promise<void>;
  };
}
