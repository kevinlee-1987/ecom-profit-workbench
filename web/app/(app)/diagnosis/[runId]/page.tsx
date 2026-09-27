import { ReportView } from '../../../../components/diagnosis/ReportView.js';

/** 体检报告页（007 T026） */
export default async function DiagnosisReportPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">体检报告</h1>
        <a href="/diagnosis" className="text-sm text-blue-700 underline">
          体检历史
        </a>
      </div>
      <ReportView runId={runId} />
    </div>
  );
}
