namespace BGL_BT_App.Backend.DTOs;

public record UpdateActivityActualsDto(
    Guid    ActivityId,
    string? ActualStartDate,
    string? ActualEndDate,
    string? MediaFileUrl,
    string? MediaFileName,
    string? MediaFileType,
    List<MediaFileDto>? MediaFiles,
    string? DailyData = null,  // JSON: [{date, enquiryPlanned, enquiryActual, ...}]
    decimal? ActualBudget = null   // [BTL-2026-12-12] null = not sent / unchanged
);