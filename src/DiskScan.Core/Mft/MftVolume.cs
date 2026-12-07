namespace DiskScan.Core.Mft;

/// <summary>Thrown when the fast MFT path cannot be used on a volume (the caller can fall back to a directory walk).</summary>
public class MftUnavailableException : Exception
{
    public MftUnavailableException(string message) : base(message) { }
}

/// <summary>Windows refused access to the raw volume. The scanner never tries to elevate itself.</summary>
public sealed class MftAccessDeniedException : MftUnavailableException
{
    public MftAccessDeniedException(string drive) : base(
        $"Access denied opening volume {drive}. Reading the MFT needs an elevated (Administrator) process. " +
        "Run the scanner from an elevated terminal, or run it through a Scheduled Task configured with " +
        "'Run with highest privileges'. The scanner does not try to elevate itself.")
    { }
}

/// <summary>
/// The two read-only questions we ask a volume. Real implementation talks to Windows; tests use a fake,
/// so all scanning logic can be verified without touching a disk.
/// </summary>
public interface IMftVolume : IDisposable
{
    /// <summary>
    /// Next buffer of FSCTL_ENUM_USN_DATA output (8-byte continuation value + packed USN records),
    /// or null when there is nothing more to read.
    /// </summary>
    byte[]? ReadUsnBuffer(ulong startFileReference);

    /// <summary>Raw NTFS file record for this exact file reference, or null with a problem description.</summary>
    byte[]? ReadFileRecord(ulong fileReference, out string? problem);

    /// <summary>Highest MFT record number the volume can hold (from the MFT's size), or null if unknown.</summary>
    ulong? GetHighestRecordNumber();

    /// <summary>
    /// The highest in-use record whose number is at or below <paramref name="recordNumber"/>, with the number it
    /// actually has. Returns null with no problem when there is nothing at or below; null with a problem on failure.
    /// Used to walk the MFT downward without visiting unused slots.
    /// </summary>
    byte[]? ReadRecordAtOrBelow(ulong recordNumber, out ulong foundRecordNumber, out string? problem);
}

public interface IMftVolumeOpener
{
    /// <summary>Opens a volume such as "C:" for read-only MFT access. Throws MftUnavailableException if impossible.</summary>
    IMftVolume Open(string driveLetter);
}
