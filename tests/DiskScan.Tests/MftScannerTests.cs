using DiskScan.Core;
using DiskScan.Core.Mft;
using Xunit;

public class MftScannerTests
{
    private const ulong Root = 0x0005_0000_0000_0005;
    private const uint Dir = 0x10, Plain = 0x20, ReparseDir = 0x10 | 0x400, ReparseFile = 0x20 | 0x400;

    private static ulong Fr(ulong index, ulong sequence = 1) => (sequence << 48) | index;

    private static FakeMftVolume SampleVolume()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(10), Root, "A", Dir));
        v.Items.Add(new(Fr(20), Fr(10), "B", Dir));
        v.Items.Add(new(Fr(30), Fr(10), "f1.txt", Plain, 100));
        v.Items.Add(new(Fr(40), Fr(20), "f2.bin", Plain, 250));
        v.Items.Add(new(Fr(50), Root, "top.dat", Plain, 5));
        return v;
    }

    private static (WalkSummary Summary, List<FsEntry> Entries) Run(IMftVolume v, int progressEvery = 100_000, Action<long>? progress = null)
    {
        var entries = new List<FsEntry>();
        var s = MftScanner.Scan(v, @"C:\", entries.Add, progress, progressEvery);
        return (s, entries);
    }

    [Fact]
    public void Resolves_paths_sizes_and_counts_for_a_small_tree()
    {
        var (s, entries) = Run(SampleVolume());

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(3, s.FileCount);
        Assert.Equal(2, s.DirectoryCount);
        Assert.Equal(355, s.TotalLogicalBytes);
        Assert.Empty(s.Warnings);

        Assert.Equal(100, entries.Single(e => e.FullPath == @"C:\A\f1.txt").Length);
        Assert.Equal(250, entries.Single(e => e.FullPath == @"C:\A\B\f2.bin").Length);
        Assert.Equal(5, entries.Single(e => e.FullPath == @"C:\top.dat").Length);
        Assert.Contains(entries, e => e.FullPath == @"C:\A\B" && e.IsDirectory);
        Assert.Equal("C:#1E", entries.Single(e => e.Name == "f1.txt").FileKey);   // 30 decimal = 0x1E
    }

    [Fact]
    public void Modified_time_comes_from_the_file_record()
    {
        var (_, entries) = Run(SampleVolume());

        Assert.Equal(new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc), entries.Single(e => e.Name == "top.dat").LastWriteUtc);
    }

    [Fact]
    public void Directories_listed_after_their_children_still_resolve_thanks_to_two_passes()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(8), Fr(10), "child-dir", Dir));       // child has the lower record number
        v.Items.Add(new(Fr(9), Fr(8), "early.txt", Plain, 7));
        v.Items.Add(new(Fr(10), Root, "parent-dir", Dir));

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Contains(entries, e => e.FullPath == @"C:\parent-dir\child-dir\early.txt");
    }

    [Fact]
    public void Result_is_identical_whatever_the_buffer_size()
    {
        var one = SampleVolume(); one.PageSize = 1;
        var many = SampleVolume(); many.PageSize = 100;

        var (s1, e1) = Run(one);
        var (s2, e2) = Run(many);

        Assert.Equal(s2.FileCount, s1.FileCount);
        Assert.Equal(s2.TotalLogicalBytes, s1.TotalLogicalBytes);
        Assert.Equal(e2.Select(e => e.FullPath).OrderBy(x => x), e1.Select(e => e.FullPath).OrderBy(x => x));
    }

    [Fact]
    public void Sequence_numbers_in_the_high_bits_do_not_confuse_the_continuation_logic()
    {
        var v = new FakeMftVolume { PageSize = 1 };
        v.Items.Add(new(Fr(10, sequence: 9), Root, "a.txt", Plain, 1));
        v.Items.Add(new(Fr(20, sequence: 1), Root, "b.txt", Plain, 2));
        v.Items.Add(new(Fr(30, sequence: 7), Root, "c.txt", Plain, 4));

        var (s, _) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(3, s.FileCount);
        Assert.Equal(7, s.TotalLogicalBytes);
    }

    [Fact]
    public void Orphaned_record_is_skipped_with_a_warning_and_the_scan_is_partial()
    {
        var v = SampleVolume();
        v.Items.Add(new(Fr(60), Fr(9999), "lost.txt", Plain, 1));

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.DoesNotContain(entries, e => e.Name == "lost.txt");
        Assert.Contains("not found", Assert.Single(s.Warnings).Message);
        Assert.Equal(3, s.FileCount);
    }

    [Fact]
    public void Unreadable_file_record_gives_a_zero_size_entry_plus_a_warning()
    {
        var v = SampleVolume();
        v.RecordProblems[Fr(30)] = "boom";

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, entries.Single(e => e.Name == "f1.txt").Length);
        var w = Assert.Single(s.Warnings);
        Assert.Equal(@"C:\A\f1.txt", w.Path);
        Assert.Contains("Size unavailable", w.Message);
        Assert.Contains("boom", w.Message);
    }

    [Fact]
    public void Record_reused_by_another_file_gives_a_warning_and_no_size()
    {
        var v = SampleVolume();
        v.SequenceOverrides[Fr(30)] = 99;      // the record's sequence no longer matches the USN reference

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, entries.Single(e => e.Name == "f1.txt").Length);
        Assert.Contains("another file", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void Damaged_record_header_warning_carries_the_header_bytes_for_diagnosis()
    {
        var v = SampleVolume();
        v.TornRecords.Add(Fr(30));

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, entries.Single(e => e.Name == "f1.txt").Length);
        var message = Assert.Single(s.Warnings).Message;
        Assert.Contains("Update sequence array is invalid", message);
        Assert.Contains("signature=FILE", message);
        Assert.Contains("usaCount=65535", message);
    }

    [Fact]
    public void Very_fragmented_file_is_sized_by_searching_the_mft_for_its_extension_record()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(30), Root, "docker.vhdx", Plain));
        v.HiddenExtensions[Fr(30)] = (Fr(900), 40_000_000_000);      // extension record sits far above the file's own record

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Empty(s.Warnings);
        var e = Assert.Single(entries);
        Assert.Equal(40_000_000_000, e.Length);
        Assert.Equal(1, s.FileCount);
        Assert.Equal(40_000_000_000, s.TotalLogicalBytes);
        Assert.True(v.SweepReads > 0);
    }

    [Fact]
    public void No_search_happens_when_every_size_was_found_in_place()
    {
        var v = SampleVolume();

        var (s, _) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(0, v.SweepReads);
    }

    [Fact]
    public void Several_fragmented_files_are_resolved_by_one_search_and_hard_links_all_get_the_size()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(10), Root, "dirA", Dir));
        v.Items.Add(new(Fr(30), Root, "a.vhdx", Plain));
        v.Items.Add(new(Fr(31), Fr(10), "b.db", Plain));
        v.Items.Add(new(Fr(31), Root, "b-link.db", Plain, Links: 2));      // second name for the same data
        v.HiddenExtensions[Fr(30)] = (Fr(800), 1_000);
        v.HiddenExtensions[Fr(31)] = (Fr(900), 2_000);

        var agg = new SizeAggregator(@"C:\", 10);
        var s = MftScanner.Scan(v, @"C:\", agg.Add);
        var result = agg.Build();

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(2, result.TotalFiles);                  // hard link counted once
        Assert.Equal(3_000, result.TotalLogicalBytes);
        Assert.Equal(1, result.HardLinkDuplicatesSkipped);
    }

    [Fact]
    public void Extension_record_belonging_to_a_different_file_is_not_used_by_the_search()
    {
        var v = new FakeMftVolume { ExtensionClaimsWrongBase = true };
        v.Items.Add(new(Fr(30), Root, "docker.vhdx", Plain));
        v.HiddenExtensions[Fr(30)] = (Fr(900), 40_000_000_000);

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, Assert.Single(entries).Length);
        Assert.Contains("no extension record", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void Volume_that_cannot_report_its_mft_size_gives_a_clear_warning_for_the_fragmented_file()
    {
        var v = new FakeMftVolume { SweepUnavailable = true };
        v.Items.Add(new(Fr(30), Root, "docker.vhdx", Plain));
        v.HiddenExtensions[Fr(30)] = (Fr(900), 40_000_000_000);

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, Assert.Single(entries).Length);
        Assert.Contains("did not report its MFT size", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void Large_file_whose_size_is_in_an_extension_record_gets_its_real_size()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(30), Root, "huge.pack", Plain));
        v.Extensions[Fr(30)] = (Fr(500), 5_000_000);

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(5_000_000, entries.Single().Length);
        Assert.Equal(5_000_000, s.TotalLogicalBytes);
        Assert.Equal(2, v.FileRecordReads);           // the base record and its extension record
    }

    [Fact]
    public void Unreadable_extension_record_gives_a_warning_and_no_size()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(30), Root, "huge.pack", Plain));
        v.Extensions[Fr(30)] = (Fr(500), 5_000_000);
        v.RecordProblems[Fr(500)] = "gone";

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, entries.Single().Length);
        var w = Assert.Single(s.Warnings);
        Assert.Contains("Extension record could not be read", w.Message);
        Assert.Contains("gone", w.Message);
    }

    [Fact]
    public void Extension_record_that_belongs_to_another_file_is_never_used_for_the_size()
    {
        var v = new FakeMftVolume { ExtensionClaimsWrongBase = true };
        v.Items.Add(new(Fr(30), Root, "huge.pack", Plain));
        v.Extensions[Fr(30)] = (Fr(500), 5_000_000);

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(0, entries.Single().Length);
        Assert.Contains("different file", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void Record_inside_a_hidden_system_folder_gets_its_path_from_that_folders_own_record()
    {
        var v = new FakeMftVolume();
        v.HiddenDirectories[Fr(29)] = (0x000B_0000_0000_000B, "$Deleted");      // child of $Extend, not in the enumeration
        v.Items.Add(new(Fr(60), Fr(29), "00050000000313AB702E07A4", Plain, 12));

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Empty(s.Warnings);
        Assert.Contains(entries, e => e.FullPath == @"C:\$Extend\$Deleted\00050000000313AB702E07A4" && e.Length == 12);
    }

    [Fact]
    public void Record_whose_missing_parent_has_a_reused_sequence_number_stays_an_orphan()
    {
        var v = new FakeMftVolume();
        v.HiddenDirectories[(5UL << 48) | 29] = (0x000B_0000_0000_000B, "$Deleted");   // record 29 exists, but with sequence 5
        v.Items.Add(new(Fr(60), Fr(29), "stale-child", Plain, 1));                     // child remembers sequence 1

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.DoesNotContain(entries, e => e.Name == "stale-child");
        Assert.Contains("not found", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void System_files_under_Extend_are_found_instead_of_being_reported_as_orphans()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(27), 0x000B_0000_0000_000B, "$RmMetadata", Dir));
        v.Items.Add(new(Fr(32), Fr(27), "$Tops", Plain, 100));

        var (s, entries) = Run(v);

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Contains(entries, e => e.FullPath == @"C:\$Extend\$RmMetadata\$Tops" && e.Length == 100);
    }

    [Fact]
    public void Reparse_points_are_listed_but_never_sized_or_counted()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(10), Root, "junction", ReparseDir));
        v.Items.Add(new(Fr(20), Root, "link.bin", ReparseFile, 12345));
        v.Items.Add(new(Fr(30), Root, "real.txt", Plain, 9));

        var (s, entries) = Run(v);

        Assert.Equal(1, s.FileCount);
        Assert.Equal(2, s.ReparsePointCount);
        Assert.Equal(9, s.TotalLogicalBytes);
        Assert.All(entries.Where(e => e.IsReparsePoint), e => Assert.Equal(0, e.Length));
        Assert.Equal(1, v.FileRecordReads);            // only the plain file was looked up
    }

    [Fact]
    public void Hard_links_share_a_file_key_and_are_counted_once_by_the_aggregator()
    {
        var v = new FakeMftVolume();
        v.Items.Add(new(Fr(10), Root, "dirA", Dir));
        v.Items.Add(new(Fr(11), Root, "dirB", Dir));
        v.Items.Add(new(Fr(30), Fr(10), "data.bin", Plain, 1000, Links: 2));
        v.Items.Add(new(Fr(30), Fr(11), "data-link.bin", Plain, 1000, Links: 2));

        var agg = new SizeAggregator(@"C:\", 10);
        var s = MftScanner.Scan(v, @"C:\", agg.Add);
        var result = agg.Build();

        Assert.Equal(ScanStatus.Complete, s.Status);
        Assert.Equal(1, v.FileRecordReads);            // adjacent duplicates reuse the lookup
        Assert.Equal(1, result.TotalFiles);
        Assert.Equal(1000, result.TotalLogicalBytes);
        Assert.Equal(1, result.HardLinkDuplicatesSkipped);
    }

    [Fact]
    public void Enumeration_that_does_not_advance_stops_with_a_warning_instead_of_looping()
    {
        var v = new FakeMftVolume { NeverAdvance = true };

        var (s, _) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Contains(s.Warnings, w => w.Message.Contains("did not advance"));
    }

    [Fact]
    public void Volume_with_no_records_is_failed_not_complete()
    {
        var (s, _) = Run(new FakeMftVolume());

        Assert.Equal(ScanStatus.Failed, s.Status);
        Assert.Contains("no records", Assert.Single(s.Warnings).Message);
    }

    [Fact]
    public void Unsupported_usn_record_becomes_a_warning_and_other_records_still_count()
    {
        var v = SampleVolume();
        v.AddUnsupportedRecordToFirstBuffer = true;

        var (s, _) = Run(v);

        Assert.Equal(ScanStatus.Partial, s.Status);
        Assert.Equal(3, s.FileCount);
        Assert.Contains(s.Warnings, w => w.Message.StartsWith("USN:") && w.Message.Contains("version 4"));
    }

    [Fact]
    public void Access_denied_is_not_swallowed_so_the_caller_can_fall_back()
    {
        var v = SampleVolume();
        v.ThrowOnRead = new MftAccessDeniedException("C:");

        var ex = Assert.Throws<MftAccessDeniedException>(() => Run(v));
        Assert.Contains("Administrator", ex.Message);
    }

    [Fact]
    public void Progress_is_reported_every_N_records()
    {
        var ticks = new List<long>();
        Run(SampleVolume(), progressEvery: 2, progress: ticks.Add);

        Assert.Equal(new long[] { 2, 4 }, ticks);       // 5 records in pass 2
    }

    [Fact]
    public void Probe_prints_records_and_sizes_and_succeeds_on_a_working_volume()
    {
        var output = new StringWriter();

        int code = MftProbe.Run(new FakeMftOpener(SampleVolume()), "C:", elevated: true, output);

        var text = output.ToString();
        Assert.Equal(0, code);
        Assert.Contains("Running elevated: yes", text);
        Assert.Contains("Highest MFT record number: 50", text);
        Assert.Contains("Record at or below it: #50", text);
        Assert.Contains("f1.txt", text);
        Assert.Contains("size=100", text);
        Assert.Contains("usable", text);
    }

    [Fact]
    public void Probe_explains_access_denied_and_returns_a_failure_code()
    {
        var v = SampleVolume();
        v.ThrowOnRead = new MftAccessDeniedException("C:");
        var output = new StringWriter();

        int code = MftProbe.Run(new FakeMftOpener(v), "C:", elevated: false, output);

        Assert.Equal(1, code);
        Assert.Contains("Running elevated: no", output.ToString());
        Assert.Contains("Administrator", output.ToString());
    }
}
