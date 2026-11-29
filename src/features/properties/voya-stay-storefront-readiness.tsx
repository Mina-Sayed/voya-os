import Link from "next/link";

export type VoyaStayStorefrontReadiness = Readonly<{
  assigned: boolean;
  storefront_enabled: boolean;
  requests_enabled: boolean;
  privacy_configured: boolean;
  published_count: number;
  requestRuntimeConfigured: boolean;
}>;

export function VoyaStayStorefrontReadinessPanel({ readiness }: Readonly<{
  readiness: VoyaStayStorefrontReadiness | null;
}>) {
  return (
    <section aria-labelledby="stay-readiness-title" className="mt-6 rounded-2xl border border-[#d4dfda] bg-white p-5 sm:p-6">
      <h2 className="text-lg font-bold text-harbor" id="stay-readiness-title">جاهزية VOYA Stay</h2>
      {readiness ? (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
            <div><dt className="text-muted">ربط واجهة الضيوف بالمؤسسة</dt><dd className="mt-1 font-semibold">{readiness.assigned ? "تم الربط" : "في انتظار الربط"}</dd></div>
            <div><dt className="text-muted">عرض الإقامات للجمهور</dt><dd className="mt-1 font-semibold">{readiness.storefront_enabled ? "مفعّل" : "متوقف"}</dd></div>
            <div><dt className="text-muted">الإقامات المعتمدة للنشر</dt><dd className="mt-1 font-semibold">{readiness.published_count}</dd></div>
            <div><dt className="text-muted">إشعار الخصوصية</dt><dd className="mt-1 font-semibold">{readiness.privacy_configured ? "مضبوط" : "في انتظار الإعداد"}</dd></div>
            <div><dt className="text-muted">استقبال الطلبات</dt><dd className="mt-1 font-semibold">{readiness.requests_enabled ? "مفعّل في قاعدة البيانات" : "متوقف"}</dd></div>
            {readiness.assigned ? <div><dt className="text-muted">حماية نموذج الطلب</dt><dd className="mt-1 font-semibold">{readiness.requestRuntimeConfigured ? "مضبوطة في التطبيق" : "في انتظار الإعداد"}</dd></div> : null}
          </dl>
          {readiness.storefront_enabled && readiness.published_count > 0
            ? <Link className="mt-4 inline-block text-sm font-semibold text-tide underline" href="/stay/search">زيارة الإقامات المنشورة</Link>
            : <p className="mt-4 text-sm text-muted">{readiness.storefront_enabled ? "انشر إعلانًا من بطاقة عقار نشط عشان يظهر للضيوف." : "مسؤول المنصة يربط المؤسسة ويفعّل العرض قبل نشر الإعلانات."}</p>}
        </>
      ) : <p className="mt-3 text-sm text-muted">تعذر قراءة إعدادات VOYA Stay حاليًا. جرّب تحديث الصفحة.</p>}
    </section>
  );
}
