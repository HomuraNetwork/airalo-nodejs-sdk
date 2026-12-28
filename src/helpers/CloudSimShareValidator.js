const AiraloException = require("../exceptions/AiraloException");

class CloudSimShareValidator {
  static EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  static ALLOWED_SHARING_OPTIONS = ["link", "pdf"];

  /**
   * Validates the CloudSimShare payload
   * @param {Object} simCloudShare - The cloud sim share payload
   * @param {Array} requiredFields - Array of required field names
   * @returns {boolean} - Returns true if validation passes
   * @throws {AiraloException} - Throws exception if validation fails
   */
  static validate(simCloudShare, requiredFields = []) {
    if (!simCloudShare || typeof simCloudShare !== "object")
      throw new AiraloException("Missing eSIM sharing options");
    this.checkRequiredFields(simCloudShare, requiredFields);
    if (
      simCloudShare.sharing_option != null &&
      (!Array.isArray(simCloudShare.sharing_option) ||
        !simCloudShare.sharing_option.length)
    )
      throw new AiraloException("Invalid sharing_option");
    if (
      simCloudShare.copy_address != null &&
      !Array.isArray(simCloudShare.copy_address)
    )
      throw new AiraloException("Invalid copy_address");

    if (
      simCloudShare.to_email &&
      !this.EMAIL_REGEX.test(simCloudShare.to_email)
    ) {
      throw new AiraloException("The to_email must be valid email address");
    }

    if (
      simCloudShare.sharing_option &&
      Array.isArray(simCloudShare.sharing_option)
    ) {
      for (const sharingOption of simCloudShare.sharing_option) {
        if (!this.ALLOWED_SHARING_OPTIONS.includes(sharingOption)) {
          throw new AiraloException(
            `The sharing_option may be ${this.ALLOWED_SHARING_OPTIONS.join(" or ")} or both`,
          );
        }
      }
    }

    if (
      simCloudShare.copy_address &&
      Array.isArray(simCloudShare.copy_address)
    ) {
      for (const eachCCemail of simCloudShare.copy_address) {
        if (!this.EMAIL_REGEX.test(eachCCemail)) {
          throw new AiraloException(
            "The copy_address must be valid email address",
          );
        }
      }
    }

    return true;
  }

  /**
   * Checks if all required fields are present
   * @param {Object} simCloudShare - The cloud sim share payload
   * @param {Array} requiredFields - Array of required field names
   * @returns {boolean} - Returns true if all required fields are present
   * @throws {AiraloException} - Throws exception if required field is missing
   */
  static checkRequiredFields(simCloudShare, requiredFields) {
    for (const field of requiredFields) {
      if (!simCloudShare[field]) {
        throw new AiraloException(`The ${field} is required`);
      }
    }

    return true;
  }
}

module.exports = CloudSimShareValidator;
