using DiskScan.Core.Mft;
using Xunit;

public class MftPathResolverTests
{
    // Real NTFS references carry a sequence number in the top 16 bits; the root is record 5.
    private const ulong Root = 0x0005_0000_0000_0005;

    private static UsnRecord Dir(ulong reference, ulong parent, string name) =>
        new(reference, parent, name, 0x10, 2);

    private static UsnRecord File(ulong reference, ulong parent, string name) =>
        new(reference, parent, name, 0x20, 2);

    [Fact]
    public void File_in_the_root_resolves_to_drive_root_path()
    {
        var resolver = new MftPathResolver(@"C:\");

        var path = resolver.ResolvePath(File(100, Root, "pagefile.sys"), out var problem);

        Assert.Equal(@"C:\pagefile.sys", path);
        Assert.Null(problem);
    }

    [Fact]
    public void Nested_directories_resolve_in_any_insertion_order()
    {
        var resolver = new MftPathResolver(@"C:\");
        // Children added before their parents, like real MFT order.
        resolver.AddDirectory(Dir(30, 20, "deep"));
        resolver.AddDirectory(Dir(20, 10, "mid"));
        resolver.AddDirectory(Dir(10, Root, "top"));

        var path = resolver.ResolvePath(File(99, 30, "file.txt"), out var problem);

        Assert.Equal(@"C:\top\mid\deep\file.txt", path);
        Assert.Null(problem);
    }

    [Fact]
    public void Directory_paths_are_correct_after_caching()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(10, Root, "a"));
        resolver.AddDirectory(Dir(20, 10, "b"));

        Assert.Equal(@"C:\a\b", resolver.ResolveDirectory(20, out _));
        Assert.Equal(@"C:\a\b", resolver.ResolveDirectory(20, out _));   // second call uses the cache
        Assert.Equal(@"C:\a", resolver.ResolveDirectory(10, out _));
    }

    [Fact]
    public void Root_is_recognised_whatever_its_sequence_number()
    {
        var resolver = new MftPathResolver(@"D:\");

        Assert.Equal(@"D:\x.txt", resolver.ResolvePath(File(1, 5, "x.txt"), out _));
        Assert.Equal(@"D:\y.txt", resolver.ResolvePath(File(2, 0x0001_0000_0000_0005, "y.txt"), out _));
    }

    [Fact]
    public void Orphaned_record_returns_null_with_a_problem_never_a_guessed_path()
    {
        var resolver = new MftPathResolver(@"C:\");

        var path = resolver.ResolvePath(File(99, 12345, "lost.txt"), out var problem);

        Assert.Null(path);
        Assert.Contains("not found", problem);
    }

    [Fact]
    public void Stale_sequence_number_on_the_parent_is_treated_as_an_orphan()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(0x0002_0000_0000_0010, Root, "folder"));

        // Parent reference has the same record number but a different sequence number.
        var path = resolver.ResolvePath(File(99, 0x0003_0000_0000_0010, "f.txt"), out var problem);

        Assert.Null(path);
        Assert.NotNull(problem);
    }

    [Fact]
    public void Directory_loop_is_detected_instead_of_hanging()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(10, 20, "a"));
        resolver.AddDirectory(Dir(20, 10, "b"));

        var path = resolver.ResolvePath(File(99, 10, "f.txt"), out var problem);

        Assert.Null(path);
        Assert.Contains("loops", problem);
    }

    [Fact]
    public void Directory_that_is_its_own_parent_is_detected()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(10, 10, "self"));

        Assert.Null(resolver.ResolvePath(File(99, 10, "f.txt"), out var problem));
        Assert.NotNull(problem);
    }

    [Theory]
    [InlineData(@"bad\name")]
    [InlineData("bad/name")]
    [InlineData("..")]
    [InlineData(".")]
    [InlineData("")]
    public void Unsafe_file_names_are_rejected(string name)
    {
        var resolver = new MftPathResolver(@"C:\");

        Assert.Null(resolver.ResolvePath(File(1, Root, name), out var problem));
        Assert.NotNull(problem);
    }

    [Fact]
    public void Unsafe_name_on_a_parent_directory_blocks_all_its_children()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(10, Root, @"evil\..\dir"));

        Assert.Null(resolver.ResolvePath(File(99, 10, "f.txt"), out var problem));
        Assert.Contains("unsafe", problem);
    }

    [Fact]
    public void A_failed_chain_does_not_poison_the_cache_for_good_directories()
    {
        var resolver = new MftPathResolver(@"C:\");
        resolver.AddDirectory(Dir(10, Root, "good"));
        resolver.AddDirectory(Dir(20, 999, "orphan"));   // parent 999 is missing

        Assert.Null(resolver.ResolveDirectory(20, out _));
        Assert.Equal(@"C:\good", resolver.ResolveDirectory(10, out _));
    }

    [Fact]
    public void Children_of_the_hidden_Extend_system_folder_resolve_under_it()
    {
        var resolver = new MftPathResolver(@"D:\");
        resolver.AddDirectory(Dir(0x0001_0000_0000_001B, 0x000B_0000_0000_000B, "$RmMetadata"));   // parent = record 11

        var path = resolver.ResolvePath(File(0x20, 0x0001_0000_0000_001B, "$Tops"), out var problem);

        Assert.Equal(@"D:\$Extend\$RmMetadata\$Tops", path);
        Assert.Null(problem);
    }

    [Fact]
    public void A_file_directly_inside_Extend_resolves_but_other_low_record_numbers_are_still_orphans()
    {
        var resolver = new MftPathResolver(@"D:\");

        Assert.Equal(@"D:\$Extend\$UsnJrnl", resolver.ResolvePath(File(40, 11, "$UsnJrnl"), out _));
        Assert.Null(resolver.ResolvePath(File(41, 12, "lost"), out var problem));   // record 12 is not a known folder
        Assert.Contains("not found", problem);
    }

    [Fact]
    public void Missing_parent_is_looked_up_once_and_then_used_like_any_other_directory()
    {
        int lookups = 0;
        var resolver = new MftPathResolver(@"C:\", reference =>
        {
            lookups++;
            return reference == 77 ? Dir(77, Root, "hidden") : null;
        });

        Assert.Equal(@"C:\hidden\a.txt", resolver.ResolvePath(File(1, 77, "a.txt"), out _));
        Assert.Equal(@"C:\hidden\b.txt", resolver.ResolvePath(File(2, 77, "b.txt"), out _));
        Assert.Equal(1, lookups);
    }

    [Fact]
    public void Failed_lookup_is_not_retried_and_the_record_stays_an_orphan()
    {
        int lookups = 0;
        var resolver = new MftPathResolver(@"C:\", _ => { lookups++; return null; });

        Assert.Null(resolver.ResolvePath(File(1, 99, "a"), out var problem));
        Assert.Null(resolver.ResolvePath(File(2, 99, "b"), out _));
        Assert.Contains("not found", problem);
        Assert.Equal(1, lookups);
    }

    [Fact]
    public void Lookup_result_that_is_not_a_directory_is_ignored()
    {
        var resolver = new MftPathResolver(@"C:\", reference => File(reference, Root, "not-a-dir"));

        Assert.Null(resolver.ResolvePath(File(1, 55, "a"), out var problem));
        Assert.NotNull(problem);
    }

    [Fact]
    public void Only_directory_records_can_be_added()
    {
        var resolver = new MftPathResolver(@"C:\");

        Assert.Throws<ArgumentException>(() => resolver.AddDirectory(File(1, Root, "f.txt")));
    }
}
