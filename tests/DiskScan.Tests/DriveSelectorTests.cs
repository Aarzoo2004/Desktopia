using DiskScan.Core;
using Xunit;

public class DriveSelectorTests
{
    private sealed class FakeProvider : IVolumeProvider
    {
        public IReadOnlyList<VolumeInfo> GetFixedVolumes() => new[]
        {
            new VolumeInfo("C:", "Windows", "NTFS", 100, 10),
            new VolumeInfo("D:", "Data", "NTFS", 200, 50),
        };
    }

    [Theory]
    [InlineData("C", "C:")]
    [InlineData("c:", "C:")]
    [InlineData("D:\\", "D:")]
    [InlineData(" e: ", "E:")]
    public void Normalize_accepts_drive_letters(string input, string expected)
        => Assert.Equal(expected, DriveSelector.Normalize(input));

    [Theory]
    [InlineData("")]
    [InlineData("CC:")]
    [InlineData("C:\\Windows")]
    [InlineData("..")]
    [InlineData("1:")]
    public void Normalize_rejects_everything_else(string input)
        => Assert.Null(DriveSelector.Normalize(input));

    [Fact]
    public void Missing_drive_is_skipped_not_fatal()
    {
        var r = DriveSelector.Resolve(new[] { "C:", "D:", "E:" }, new FakeProvider());
        Assert.Equal(DriveStatus.Ok, r[0].Status);
        Assert.Equal(DriveStatus.Ok, r[1].Status);
        Assert.Equal(DriveStatus.NotPresent, r[2].Status);
    }

    [Fact]
    public void Duplicates_are_removed()
    {
        var r = DriveSelector.Resolve(new[] { "C:", "c", "C:\\" }, new FakeProvider());
        Assert.Single(r);
    }

    [Fact]
    public void Invalid_input_is_reported()
    {
        var r = DriveSelector.Resolve(new[] { "C:\\Windows" }, new FakeProvider());
        Assert.Equal(DriveStatus.Invalid, r[0].Status);
    }
}
