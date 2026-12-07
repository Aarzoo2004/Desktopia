namespace DiskScan.Core.Mft;

/// <summary>
/// A small, safe "does the fast path work on this PC?" check. It reads one buffer of records and a handful of
/// file records, prints what it found, and stops. Read-only; scans nothing else.
/// </summary>
public static class MftProbe
{
    public static int Run(IMftVolumeOpener opener, string driveLetter, bool elevated, TextWriter output)
    {
        output.WriteLine($"MFT probe for {driveLetter} (read-only; no files are changed)");
        output.WriteLine($"Running elevated: {(elevated ? "yes" : "no")}");

        try
        {
            using var volume = opener.Open(driveLetter);

            var buffer = volume.ReadUsnBuffer(0);
            if (buffer is null)
            {
                output.WriteLine("The volume returned no USN data.");
                return 1;
            }

            var batch = UsnRecordParser.ParseBuffer(buffer);
            output.WriteLine($"First buffer: {buffer.Length:N0} bytes, {batch.Records.Count} records, " +
                             $"{batch.Problems.Count} problems, next start 0x{batch.NextStartFileReference:X}");
            foreach (var p in batch.Problems.Take(5)) output.WriteLine($"  problem: {p}");

            output.WriteLine("First records:");
            foreach (var r in batch.Records.Take(10))
                output.WriteLine($"  0x{r.FileReference:X16}  parent 0x{r.ParentReference:X16}  {Kind(r),-9} {r.Name}");

            var highest = volume.GetHighestRecordNumber();
            output.WriteLine(highest is null
                ? "Highest MFT record number: unavailable"
                : $"Highest MFT record number: {highest.Value:N0}");
            if (highest is ulong top)
            {
                var sample = volume.ReadRecordAtOrBelow(top, out var foundNumber, out var sampleProblem);
                output.WriteLine(sample is null
                    ? $"Record at or below it: none ({sampleProblem ?? "nothing found"})"
                    : $"Record at or below it: #{foundNumber:N0}, base record {NtfsFileRecordParser.GetBaseRecordNumber(sample)?.ToString("N0") ?? "n/a"}");
            }

            output.WriteLine("Sizes read from raw MFT records (first 5 plain files):");
            int shown = 0;
            foreach (var r in batch.Records.Where(x => !x.IsDirectory && !x.IsReparsePoint))
            {
                if (shown++ >= 5) break;
                var raw = volume.ReadFileRecord(r.FileReference, out var readProblem);
                if (raw is null) { output.WriteLine($"  {r.Name}: record unavailable: {readProblem}"); continue; }

                if (shown == 1) output.WriteLine($"  (diagnostics for the first record: {NtfsFileRecordParser.Describe(raw)})");
                var parsed = NtfsFileRecordParser.Parse(raw, FixupMode.Auto);
                if (parsed.Info is null) output.WriteLine($"  {r.Name}: {parsed.Problem}");
                else output.WriteLine($"  {r.Name}: size={parsed.Info.LogicalSize:N0} bytes, " +
                                      $"lastWrite={parsed.Info.LastWriteUtc:yyyy-MM-dd HH:mm:ss}Z, links={parsed.Info.HardLinkCount}, " +
                                      $"seq(record)={parsed.Info.SequenceNumber} seq(usn)={r.FileReference >> 48}");
            }

            output.WriteLine("Probe finished: the fast MFT path is usable on this volume.");
            return 0;
        }
        catch (MftAccessDeniedException ex)
        {
            output.WriteLine(ex.Message);
            return 1;
        }
        catch (MftUnavailableException ex)
        {
            output.WriteLine($"The fast MFT path is not available: {ex.Message}");
            return 1;
        }
    }

    private static string Kind(UsnRecord r) =>
        r.IsReparsePoint ? "reparse" : r.IsDirectory ? "folder" : "file";
}
