using DiskScan.Core;
using Xunit;

public class ArgumentParserTests
{
    private static ScanOptions Ok(params string[] args)
    {
        var r = ArgumentParser.Parse(args);
        Assert.Null(r.Error);
        Assert.NotNull(r.Options);
        return r.Options!;
    }

    private static string Err(params string[] args)
    {
        var r = ArgumentParser.Parse(args);
        Assert.Null(r.Options);
        return Assert.IsType<string>(r.Error);
    }

    [Fact]
    public void Multiple_drives_with_defaults_for_top_and_format()
    {
        var o = Ok("scan", "--drives", "C:,D:,E:", "--out", "r.json");
        Assert.Equal(new[] { "C:", "D:", "E:" }, o.Drives);
        Assert.Equal(100, o.Top);
        Assert.Equal(OutputFormat.Json, o.Format);
        Assert.Null(o.Path);
        Assert.Equal("r.json", o.Out);
    }

    [Fact]
    public void Single_drive_with_top_and_csv()
    {
        var o = Ok("scan", "--drive", "c", "--top", "50", "--out", "x.csv", "--format", "CSV");
        Assert.Equal(new[] { "C:" }, o.Drives);
        Assert.Equal(50, o.Top);
        Assert.Equal(OutputFormat.Csv, o.Format);
    }

    [Fact]
    public void Path_scan_and_equals_syntax()
    {
        var o = Ok("scan", "--path=D:\\Projects", "--out=out.json");
        Assert.Equal("D:\\Projects", o.Path);
        Assert.Null(o.Drives);
    }

    [Fact]
    public void No_arguments_or_help_asks_for_help()
    {
        Assert.True(ArgumentParser.Parse(Array.Empty<string>()).ShowHelp);
        Assert.True(ArgumentParser.Parse(new[] { "--help" }).ShowHelp);
        Assert.True(ArgumentParser.Parse(new[] { "scan", "--help" }).ShowHelp);
    }

    [Fact] public void Unknown_command_is_rejected() => Assert.Contains("Unknown command", Err("delete", "--out", "x"));
    [Fact] public void Unknown_option_is_rejected() => Assert.Contains("Unknown option", Err("scan", "--out", "x", "--wipe", "yes"));
    [Fact] public void Missing_out_is_rejected() => Assert.Contains("--out", Err("scan", "--drive", "C:"));
    [Fact] public void Missing_value_is_rejected() => Assert.Contains("needs a value", Err("scan", "--out"));
    [Fact] public void Duplicate_option_is_rejected() => Assert.Contains("more than once", Err("scan", "--out", "a", "--out", "b"));

    [Fact]
    public void Only_one_source_option_allowed()
        => Assert.Contains("only one", Err("scan", "--drives", "C:", "--path", "D:\\x", "--out", "o"), StringComparison.OrdinalIgnoreCase);

    [Theory]
    [InlineData("0")]
    [InlineData("-5")]
    [InlineData("abc")]
    [InlineData("1000000")]
    public void Bad_top_is_rejected(string top)
        => Assert.Contains("--top", Err("scan", "--drive", "C:", "--top", top, "--out", "o"));

    [Theory]
    [InlineData("C:\\Windows")]
    [InlineData("CC:")]
    [InlineData("..")]
    [InlineData("C: & calc")]
    public void Bad_drive_text_is_rejected(string drive)
        => Assert.Contains("not a valid drive", Err("scan", "--drives", drive, "--out", "o"));

    [Fact]
    public void Drive_option_takes_exactly_one_drive()
        => Assert.Contains("exactly one", Err("scan", "--drive", "C:,D:", "--out", "o"));

    [Fact]
    public void Bad_format_is_rejected()
        => Assert.Contains("--format", Err("scan", "--drive", "C:", "--out", "o", "--format", "xml"));
}
